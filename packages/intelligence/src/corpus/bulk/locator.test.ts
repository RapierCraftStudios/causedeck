// The pieces a PDF locator is built from (#1274): the tar reader's data offset, which a ranged read of
// the archive turns back into the member's bytes.
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { BulkHttpError, createS3HttpSource } from './s3-http.ts';
import { readTar } from './tar.ts';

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

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

const BASE = 'https://indian-supreme-court-judgments.s3.ap-south-1.amazonaws.com/';

describe('tar entry offsets', () => {
  it('give the position of each member in the archive, whatever the chunking', async () => {
    const files = { 'a.pdf': 'alpha'.repeat(300), 'b.pdf': 'bravo', 'c.pdf': 'c'.repeat(1025) };
    const archive = tar(files);
    for (const size of [100, 512, 700, archive.length]) {
      const seen: string[] = [];
      for await (const entry of readTar(chunked(archive, size))) {
        const slice = archive.subarray(entry.offset, entry.offset + entry.data.length);
        expect(Buffer.from(slice).equals(Buffer.from(entry.data))).toBe(true);
        seen.push(entry.name);
      }
      expect(seen).toEqual(Object.keys(files));
    }
  });
});

describe('ranged reads of the dataset bucket', () => {
  const archive = tar({ 'a.pdf': 'alpha body', 'b.pdf': 'bravo body' });

  it('send a Range header and return exactly the member, verified by its sha256', async () => {
    const seen: (Record<string, string> | undefined)[] = [];
    const source = createS3HttpSource(BASE, (_url, headers) => {
      seen.push(headers);
      const [from, to] = /bytes=(\d+)-(\d+)/
        .exec(headers?.Range ?? '')
        ?.slice(1)
        .map(Number) ?? [0, 0];
      return Promise.resolve(
        new Response(new Uint8Array(archive.subarray(from, (to ?? 0) + 1)), { status: 206 }),
      );
    });
    let member: Uint8Array = new Uint8Array();
    let offset = 0;
    for await (const entry of readTar(chunked(archive, 700))) {
      if (entry.name === 'b.pdf') {
        member = entry.data;
        offset = entry.offset;
      }
    }
    const body = await source.readRange?.('data/tar/x.tar', offset, member.length);
    expect(seen[0]?.Range).toBe(`bytes=${String(offset)}-${String(offset + member.length - 1)}`);
    expect(
      createHash('sha256')
        .update(body ?? new Uint8Array())
        .digest('hex'),
    ).toBe(createHash('sha256').update(member).digest('hex'));
  });

  it('take the slice itself when the server ignores Range, and stay on the pinned host', async () => {
    const source = createS3HttpSource(BASE, () =>
      Promise.resolve(new Response(new Uint8Array(archive), { status: 200 })),
    );
    const body = await source.readRange?.('k', 512, 10);
    expect(Buffer.from(body ?? []).toString()).toBe('alpha body');
    expect(() => createS3HttpSource('https://evil.example/')).toThrow(BulkHttpError);
  });
});
