import { createHash, randomUUID } from 'node:crypto';

import { schema, type Transaction } from '@causedeck/db';
import { withTestDb } from '@causedeck/db/testing';
import type { BulkObjectSource } from '@causedeck/intelligence';
import { describe, expect, it } from 'vitest';

import { getJudgmentForReader, getJudgmentPdfKey, openJudgmentPdf } from './index.ts';

const RAW = [
  { pageNo: 2, text: '4. Ramesh Kumar met Neha Sharma at the market.\n5. The appeal fails.' },
  { pageNo: 1, text: 'BETWEEN:\nRamesh Kumar ... APPELLANT\n\n1. Heard counsel.' },
];
const REDACTED = [
  { pageNo: 2, text: '4. [A] met [B] at the market.\n5. The appeal fails.' },
  { pageNo: 1, text: 'BETWEEN:\n[A] ... APPELLANT\n\n1. Heard counsel.' },
];

async function seed(
  tx: Transaction,
  over: Partial<typeof schema.judgment.$inferInsert> = {},
): Promise<string> {
  const sha256 = randomUUID().replaceAll('-', '');
  const [row] = await tx
    .insert(schema.judgment)
    .values({
      sourceId: 'in.mhc.judgments',
      court: 'MHC',
      neutralCitation: `2026:MHC:${String(Math.floor(Math.random() * 1e6))}`,
      bench: ['Justice A', 'Justice B'],
      judgmentDate: '2026-03-04',
      sha256,
      provenance: {
        url: 'https://open-data.example/mhc/2026.tar#2026_mhc_1.pdf',
        fetchedAt: '2026-10-23T00:00:00.000Z',
        sha256,
        sourceId: 'in.mhc.judgments',
        sourceVersion: 'v1',
        tierUsed: 'http',
        costDollars: 0,
      },
      pageText: RAW,
      redactedText: REDACTED,
      caseTitle: 'X v. State',
      titleMasked: true,
      ...over,
    })
    .returning({ id: schema.judgment.id });
  return row?.id ?? '';
}

describe('getJudgmentForReader', () => {
  it('returns the citable header and the redacted text per page, never page_text', async () => {
    await withTestDb(async (tx) => {
      const id = await seed(tx);
      const found = await getJudgmentForReader(id, { db: tx });
      expect(found).not.toBeNull();
      expect(found?.title).toBe('X v. State');
      expect(found?.titleMasked).toBe(true);
      expect(found?.court).toBe('MHC');
      expect(found?.judgmentDate).toBe('2026-03-04');
      expect(found?.bench).toEqual(['Justice A', 'Justice B']);
      expect(found?.neutralCitation).toMatch(/^2026:MHC:/);
      expect(found?.pages.map((p) => p.pageNo)).toEqual([1, 2]);
      expect(found?.pages[1]?.paragraphs).toEqual([
        { number: 4, text: '4. [A] met [B] at the market.' },
        { number: 5, text: '5. The appeal fails.' },
      ]);
      const served = JSON.stringify(found);
      expect(served).not.toContain('Ramesh');
      expect(served).not.toContain('Neha');
      expect(served).not.toContain('.tar');
    });
  });

  it('is null when the judgment is absent or not yet redacted', async () => {
    await withTestDb(async (tx) => {
      expect(await getJudgmentForReader(randomUUID(), { db: tx })).toBeNull();
      const unredacted = await seed(tx, { redactedText: null, blobKey: 'corpus/mhc/1.pdf' });
      expect(await getJudgmentForReader(unredacted, { db: tx })).toBeNull();
      expect(await getJudgmentPdfKey(unredacted, { db: tx })).toBeNull();
    });
  });

  it('offers the stored PDF only when a blob key is set and the title is not masked', async () => {
    await withTestDb(async (tx) => {
      const none = await seed(tx, { titleMasked: false });
      expect((await getJudgmentForReader(none, { db: tx }))?.hasPdf).toBe(false);
      expect(await getJudgmentPdfKey(none, { db: tx })).toBeNull();

      const stored = await seed(tx, { titleMasked: false, blobKey: 'corpus/mhc/2.pdf' });
      expect((await getJudgmentForReader(stored, { db: tx }))?.hasPdf).toBe(true);
      expect(await getJudgmentPdfKey(stored, { db: tx })).toBe('corpus/mhc/2.pdf');

      const masked = await seed(tx, { blobKey: 'corpus/mhc/3.pdf' });
      expect((await getJudgmentForReader(masked, { db: tx }))?.hasPdf).toBe(false);
      expect(await getJudgmentPdfKey(masked, { db: tx })).toBeNull();
    });
  });
});

describe('openJudgmentPdf (#1274)', () => {
  /** An archive-less source: `readRange` answers with `body` whatever is asked. */
  const sourceOf = (body: string | Error, calls: { n: number } = { n: 0 }) => ({
    openSource: (): BulkObjectSource => ({
      list: () => Promise.resolve([]),
      read: () => Promise.reject(new Error('unused')),
      stream: async function* () {
        await Promise.resolve();
        yield new Uint8Array(0);
      },
      readRange: () => {
        calls.n += 1;
        return body instanceof Error
          ? Promise.reject(body)
          : Promise.resolve(new Uint8Array(Buffer.from(body)));
      },
    }),
  });
  const locatorFor = (body: string) => ({
    bucket: 'indian-supreme-court-judgments',
    archiveKey: 'data/tar/year=2023/english/english.tar',
    member: 'a.pdf',
    offset: 512,
    size: Buffer.byteLength(body),
    sha256: createHash('sha256').update(body).digest('hex'),
  });
  const blobs = () => {
    const held = new Map<string, Uint8Array>();
    return {
      held,
      store: {
        has: (s: string) => Promise.resolve(held.has(s)),
        put: (s: string, b: Uint8Array) => {
          held.set(s, b);
          return Promise.resolve();
        },
        delete: (s: string) => {
          held.delete(s);
          return Promise.resolve();
        },
      },
    };
  };

  it('fetches a located original into an empty cache, verifies it and then serves the cached copy', async () => {
    await withTestDb(async (tx) => {
      const body = '%PDF original bytes';
      const loc = locatorFor(body);
      const id = await seed(tx, { titleMasked: false, sha256: loc.sha256, pdfLocator: loc });
      const found = await getJudgmentForReader(id, { db: tx });
      expect(found?.hasPdf).toBe(true);
      const calls = { n: 0 };
      const cache = blobs();
      const deps = { db: tx, store: cache.store, capBytes: 1000, ...sourceOf(body, calls) };
      const first = await openJudgmentPdf(id, deps);
      expect(first.kind).toBe('bytes');
      expect(Buffer.from((first as { body: Uint8Array }).body).toString()).toBe(body);
      expect(cache.held.has(loc.sha256)).toBe(true);
      const second = await openJudgmentPdf(id, deps);
      expect(second).toEqual({ kind: 'stored', key: `corpus/${loc.sha256}.pdf` });
      expect(calls.n).toBe(1);
    });
  });

  it('keeps the cached bytes of all judgments under the cap, evicting the least recently used', async () => {
    await withTestDb(async (tx) => {
      const cache = blobs();
      const bodies = ['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)];
      const ids: string[] = [];
      for (const body of bodies) {
        const loc = locatorFor(body);
        ids.push(await seed(tx, { titleMasked: false, sha256: loc.sha256, pdfLocator: loc }));
      }
      for (const [i, body] of bodies.entries()) {
        await openJudgmentPdf(ids[i] as string, {
          db: tx,
          store: cache.store,
          capBytes: 250,
          ...sourceOf(body),
        });
        const total = [...cache.held.values()].reduce((n, b) => n + b.byteLength, 0);
        expect(total).toBeLessThanOrEqual(250);
      }
      expect(cache.held.size).toBe(2);
      expect(cache.held.has(locatorFor(bodies[0] as string).sha256)).toBe(false);
    });
  });

  it('never serves a masked, sensitive or unredacted judgment, located or not', async () => {
    await withTestDb(async (tx) => {
      const body = '%PDF original bytes';
      const loc = locatorFor(body);
      const calls = { n: 0 };
      const deps = { db: tx, store: blobs().store, capBytes: 1000, ...sourceOf(body, calls) };
      const masked = await seed(tx, { sha256: loc.sha256, pdfLocator: loc, titleMasked: true });
      expect(await openJudgmentPdf(masked, deps)).toEqual({ kind: 'absent' });
      const l2 = locatorFor('other');
      const sensitive = await seed(tx, {
        sha256: l2.sha256,
        pdfLocator: l2,
        titleMasked: false,
        sensitiveCategory: 'pocso',
      });
      expect(await openJudgmentPdf(sensitive, deps)).toEqual({ kind: 'absent' });
      const l3 = locatorFor('third');
      const raw = await seed(tx, {
        sha256: l3.sha256,
        pdfLocator: l3,
        titleMasked: false,
        redactedText: null,
      });
      expect(await openJudgmentPdf(raw, deps)).toEqual({ kind: 'absent' });
      expect(calls.n).toBe(0);
      const found = await getJudgmentForReader(masked, { db: tx });
      expect(found?.hasPdf).toBe(false);
    });
  });

  it('answers unavailable when the source cannot be read or the bytes do not match', async () => {
    await withTestDb(async (tx) => {
      const body = '%PDF original bytes';
      const loc = locatorFor(body);
      const id = await seed(tx, { titleMasked: false, sha256: loc.sha256, pdfLocator: loc });
      const cache = blobs();
      const down = await openJudgmentPdf(id, {
        db: tx,
        store: cache.store,
        capBytes: 1000,
        ...sourceOf(new TypeError('fetch failed')),
      });
      expect(down).toEqual({ kind: 'unavailable' });
      const wrong = await openJudgmentPdf(id, {
        db: tx,
        store: cache.store,
        capBytes: 1000,
        ...sourceOf('tampered bytes'),
      });
      expect(wrong).toEqual({ kind: 'unavailable' });
      expect(cache.held.size).toBe(0);
    });
  });
});
