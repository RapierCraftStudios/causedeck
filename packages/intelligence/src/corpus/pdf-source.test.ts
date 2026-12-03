import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { describe, expect, it, vi } from 'vitest';

import type { BulkObjectSource } from './bulk/types.ts';
import { readTar } from './bulk/tar.ts';
import {
  fetchLocatedPdf,
  openLocatedPdf,
  PdfShaMismatchError,
  PdfSourceUnavailableError,
  type PdfCacheIndex,
  type PdfCacheStore,
  type PdfLocator,
} from './pdf-source.ts';

const ARCHIVE = 'data/tar/year=2023/english/english.tar';

function tar(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 'utf8');
    header.write(`${Buffer.byteLength(content).toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    header.write('0', 156, 'ascii');
    parts.push(
      header,
      Buffer.from(content),
      Buffer.alloc((512 - (Buffer.byteLength(content) % 512)) % 512),
    );
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** An archive of `files`, a source over it, and the locator of each member. */
async function fixture(files: Record<string, string>, archiveKey = ARCHIVE, gzip = false) {
  const raw = tar(files);
  const archive = gzip ? gzipSync(raw) : raw;
  const reads = { range: 0, stream: 0 };
  const source: BulkObjectSource = {
    list: () => Promise.resolve([]),
    read: () => Promise.reject(new Error('unused')),
    readRange: (_key, offset, length) => {
      reads.range += 1;
      return Promise.resolve(new Uint8Array(archive.subarray(offset, offset + length)));
    },
    stream: async function* () {
      await Promise.resolve();
      reads.stream += 1;
      yield new Uint8Array(archive);
    },
  };
  const locators: Record<string, PdfLocator> = {};
  async function* whole(): AsyncGenerator<Uint8Array> {
    await Promise.resolve();
    yield new Uint8Array(raw);
  }
  for await (const entry of readTar(whole())) {
    locators[entry.name] = {
      bucket: 'indian-supreme-court-judgments',
      archiveKey,
      member: entry.name,
      offset: gzip ? null : entry.offset,
      size: entry.data.byteLength,
      sha256: createHash('sha256').update(entry.data).digest('hex'),
    };
  }
  return { source, reads, locators, deps: { openSource: () => source } };
}

/** An in-memory blob store and cache index that apply the cap the way the Postgres index does. */
function memoryCache(shaOf: (id: string) => string) {
  const blobs = new Map<string, Uint8Array>();
  const rows = new Map<string, { sha: string; bytes: number; at: number }>();
  let clock = 0;
  let peak = 0;
  const total = (): number => [...rows.values()].reduce((n, r) => n + r.bytes, 0);
  const store: PdfCacheStore = {
    has: (s) => Promise.resolve(blobs.has(s)),
    put: (s, body) => {
      blobs.set(s, body);
      peak = Math.max(
        peak,
        [...blobs.values()].reduce((n, b) => n + b.byteLength, 0),
      );
      return Promise.resolve();
    },
    delete: (s) => {
      blobs.delete(s);
      return Promise.resolve();
    },
  };
  const index: PdfCacheIndex = {
    touch: (id) => {
      const row = rows.get(id);
      if (row) row.at = clock += 1;
      return Promise.resolve();
    },
    reserve: async (id, size, cap, evict) => {
      if (size > cap) return false;
      rows.delete(id);
      while (total() + size > cap) {
        const oldest = [...rows.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest === undefined) break;
        await evict(oldest[1].sha);
        rows.delete(oldest[0]);
      }
      return true;
    },
    release: (id) => {
      rows.delete(id);
      return Promise.resolve();
    },
  };
  // `reserve` leaves recording to the caller's row, as the Postgres index does in one statement.
  const reserve = index.reserve.bind(index);
  index.reserve = async (id, size, cap, evict) => {
    const ok = await reserve(id, size, cap, evict);
    if (ok) rows.set(id, { sha: shaOf(id), bytes: size, at: (clock += 1) });
    return ok;
  };
  return { blobs, rows, store, index, peak: () => peak };
}

describe('fetchLocatedPdf', () => {
  it('reads the member by range and verifies its sha256', async () => {
    const f = await fixture({ 'a.pdf': 'alpha body', 'b.pdf': 'bravo body' });
    const bytes = await fetchLocatedPdf(f.locators['b.pdf'] as PdfLocator, f.deps);
    expect(Buffer.from(bytes).toString()).toBe('bravo body');
    expect(f.reads).toEqual({ range: 1, stream: 0 });
  });

  it('streams a gzip archive to the member when there is no offset', async () => {
    const f = await fixture(
      { 'a.pdf': 'alpha body', 'b.pdf': 'bravo body' },
      `${ARCHIVE}.gz`,
      true,
    );
    const bytes = await fetchLocatedPdf(f.locators['b.pdf'] as PdfLocator, f.deps);
    expect(Buffer.from(bytes).toString()).toBe('bravo body');
    expect(f.reads.stream).toBe(1);
  });

  it('refuses bytes that do not hash to the locator', async () => {
    const f = await fixture({ 'a.pdf': 'alpha body' });
    const locator = { ...(f.locators['a.pdf'] as PdfLocator), sha256: sha('something else') };
    await expect(fetchLocatedPdf(locator, f.deps)).rejects.toBeInstanceOf(PdfShaMismatchError);
  });

  it('reports an unreachable bucket or a missing member as unavailable', async () => {
    const f = await fixture({ 'a.pdf': 'alpha body' });
    const down = {
      openSource: (): BulkObjectSource => ({
        ...f.source,
        readRange: () => Promise.reject(new TypeError('fetch failed')),
      }),
    };
    await expect(fetchLocatedPdf(f.locators['a.pdf'] as PdfLocator, down)).rejects.toBeInstanceOf(
      PdfSourceUnavailableError,
    );
    const missing = { ...(f.locators['a.pdf'] as PdfLocator), offset: null, member: 'nope.pdf' };
    await expect(fetchLocatedPdf(missing, f.deps)).rejects.toBeInstanceOf(
      PdfSourceUnavailableError,
    );
  });
});

describe('openLocatedPdf', () => {
  it('fetches into an empty cache, then serves from the cache without another fetch', async () => {
    const f = await fixture({ 'a.pdf': 'alpha body' });
    const cache = memoryCache((id) => id);
    const locator = f.locators['a.pdf'] as PdfLocator;
    const deps = { ...f.deps, store: cache.store, index: cache.index, capBytes: 1000 };
    const first = await openLocatedPdf(deps, {
      id: 'j1',
      sha256: locator.sha256,
      locator,
      cached: false,
    });
    expect(first.kind).toBe('bytes');
    expect(cache.blobs.has(locator.sha256)).toBe(true);
    const second = await openLocatedPdf(deps, {
      id: 'j1',
      sha256: locator.sha256,
      locator,
      cached: true,
    });
    expect(second).toEqual({ kind: 'cached', sha256: locator.sha256 });
    expect(f.reads.range).toBe(1);
  });

  it('never caches bytes that fail verification', async () => {
    const f = await fixture({ 'a.pdf': 'alpha body' });
    const cache = memoryCache((id) => id);
    const locator = { ...(f.locators['a.pdf'] as PdfLocator), sha256: sha('other') };
    await expect(
      openLocatedPdf(
        { ...f.deps, store: cache.store, index: cache.index, capBytes: 1000 },
        { id: 'j1', sha256: locator.sha256, locator, cached: false },
      ),
    ).rejects.toBeInstanceOf(PdfShaMismatchError);
    expect(cache.blobs.size).toBe(0);
  });

  it('keeps the cache under its cap across many opens, evicting the least recently used', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i += 1) files[`p${String(i)}.pdf`] = String(i).repeat(100);
    const f = await fixture(files);
    const cache = memoryCache((id) => (f.locators[id] as PdfLocator).sha256);
    const cap = 350;
    const put = vi.spyOn(cache.store, 'put');
    const rowsOf = (name: string) => {
      const locator = f.locators[name] as PdfLocator;
      return { id: name, sha256: locator.sha256, locator, cached: false };
    };
    for (const name of Object.keys(files)) {
      await openLocatedPdf(
        { ...f.deps, store: cache.store, index: cache.index, capBytes: cap },
        rowsOf(name),
      );
    }
    expect(put).toHaveBeenCalledTimes(8);
    expect(cache.peak()).toBeLessThanOrEqual(cap);
    expect(cache.blobs.size).toBe(3);
    // The newest three remain.
    for (const name of ['p5.pdf', 'p6.pdf', 'p7.pdf']) {
      expect(cache.blobs.has((f.locators[name] as PdfLocator).sha256)).toBe(true);
    }
  });

  it('streams a PDF larger than the cap without caching it', async () => {
    const f = await fixture({ 'big.pdf': 'x'.repeat(500) });
    const cache = memoryCache((id) => id);
    const locator = f.locators['big.pdf'] as PdfLocator;
    const opened = await openLocatedPdf(
      { ...f.deps, store: cache.store, index: cache.index, capBytes: 100 },
      { id: 'j', sha256: locator.sha256, locator, cached: false },
    );
    expect(opened.kind).toBe('bytes');
    expect(cache.blobs.size).toBe(0);
  });
});
