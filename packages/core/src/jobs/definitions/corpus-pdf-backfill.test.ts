import { createHash, randomUUID } from 'node:crypto';

import { schema, type Transaction } from '@causedeck/db';
import { withTestDb } from '@causedeck/db/testing';
import type { BulkObjectSource } from '@causedeck/intelligence';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import {
  corpusPdfBackfill,
  corpusPdfBackfillSchema,
  runCorpusPdfBackfill,
} from './corpus-pdf-backfill.ts';

const log = { info: vi.fn(), warn: vi.fn() } as never;
const ARCHIVE = 'data/tar/year=2023/english/english.tar';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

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

const sourceOf = (files: Record<string, string>, corrupt = false): BulkObjectSource => {
  const archive = tar(files);
  return {
    list: (prefix) => Promise.resolve([ARCHIVE].filter((k) => k.startsWith(prefix))),
    read: () => Promise.reject(new Error('unused')),
    readRange: (_key, offset, length) =>
      Promise.resolve(
        corrupt
          ? new Uint8Array(length)
          : new Uint8Array(archive.subarray(offset, offset + length)),
      ),
    stream: async function* () {
      await Promise.resolve();
      yield new Uint8Array(archive);
    },
  };
};

async function seed(tx: Transaction, body: string, blobKey: string | null): Promise<string> {
  const sha256 = sha(body);
  const [row] = await tx
    .insert(schema.judgment)
    .values({
      sourceId: 'aws-open-data-sc',
      court: 'INSC',
      sha256,
      blobKey,
      provenance: {
        url: `https://x.example/${sha256}`,
        fetchedAt: '2026-10-23T00:00:00.000Z',
        sha256,
        sourceId: 'aws-open-data-sc',
        sourceVersion: 'aws-open-data',
        tierUsed: 'http',
        costDollars: 0,
      },
      pageText: [{ pageNo: 1, text: body }],
    })
    .returning({ id: schema.judgment.id });
  return row?.id ?? '';
}

async function clearSource(tx: Transaction): Promise<void> {
  await tx
    .update(schema.source)
    .set({ termsStatus: 'cleared', counselStatus: 'cleared', clearedAt: new Date() })
    .where(eq(schema.source.id, 'aws-open-data-sc'));
}

const payload = { dataset: 'sc' as const };

describe('system.corpus.pdf-backfill', () => {
  it('is off by default: no schedule, one run per dataset and court', () => {
    expect(corpusPdfBackfill.name).toBe('system.corpus.pdf-backfill');
    expect(corpusPdfBackfill.schedule).toBeUndefined();
    expect(corpusPdfBackfillSchema.safeParse({ dataset: 'sc', yearFrom: 2023 }).success).toBe(
      false,
    );
  });

  it('records locators and deletes the stored blobs once they verify; a re-run does nothing', async () => {
    await withTestDb(async (tx) => {
      await clearSource(tx);
      const files = { 'a.pdf': `alpha ${randomUUID()}`, 'b.pdf': `bravo ${randomUUID()}` };
      const a = await seed(tx, files['a.pdf'], `corpus/${sha(files['a.pdf'])}.pdf`);
      const b = await seed(tx, files['b.pdf'], null);
      const deleted: string[] = [];
      const deps = {
        db: tx,
        openSource: () => sourceOf({ ...files, 'orphan.pdf': 'no judgment' }),
        deleteBlob: (s: string) => {
          deleted.push(s);
          return Promise.resolve();
        },
      };
      const first = await runCorpusPdfBackfill({ log }, payload, deps);
      expect(first).toMatchObject({ archives: 1, members: 3, located: 2, freed: 1, unmatched: 1 });
      expect(first.bytesFreed).toBe(Buffer.byteLength(files['a.pdf']));
      expect(deleted).toEqual([sha(files['a.pdf'])]);
      const [rowA] = await tx.select().from(schema.judgment).where(eq(schema.judgment.id, a));
      expect(rowA?.blobKey).toBeNull();
      expect(rowA?.pdfLocator).toMatchObject({
        bucket: 'indian-supreme-court-judgments',
        archiveKey: ARCHIVE,
        member: 'a.pdf',
        sha256: sha(files['a.pdf']),
      });
      const [rowB] = await tx.select().from(schema.judgment).where(eq(schema.judgment.id, b));
      expect(rowB?.pdfLocator).not.toBeNull();
      const again = await runCorpusPdfBackfill({ log }, payload, deps);
      expect(again).toMatchObject({ archives: 0, members: 0, freed: 0 });
    });
  });

  it('does not delete a blob whose locator fails verification', async () => {
    await withTestDb(async (tx) => {
      await clearSource(tx);
      const body = `alpha ${randomUUID()}`;
      const id = await seed(tx, body, `corpus/${sha(body)}.pdf`);
      const deleteBlob = vi.fn(() => Promise.resolve());
      const report = await runCorpusPdfBackfill({ log }, payload, {
        db: tx,
        openSource: () => sourceOf({ 'a.pdf': body }, true),
        deleteBlob,
      });
      expect(report).toMatchObject({ failed: 1, located: 0, freed: 0 });
      expect(deleteBlob).not.toHaveBeenCalled();
      const [row] = await tx.select().from(schema.judgment).where(eq(schema.judgment.id, id));
      expect(row?.blobKey).toBe(`corpus/${sha(body)}.pdf`);
      expect(row?.pdfLocator).toBeNull();
    });
  });

  it('resumes after a member budget stop', async () => {
    await withTestDb(async (tx) => {
      await clearSource(tx);
      const files: Record<string, string> = {};
      for (let i = 0; i < 4; i += 1)
        files[`p${String(i)}.pdf`] = `body ${String(i)} ${randomUUID()}`;
      for (const body of Object.values(files)) await seed(tx, body, `corpus/${sha(body)}.pdf`);
      const deps = {
        db: tx,
        openSource: () => sourceOf(files),
        deleteBlob: () => Promise.resolve(),
      };
      const first = await runCorpusPdfBackfill({ log }, { ...payload, maxMembers: 2 }, deps);
      expect(first).toMatchObject({ members: 2, freed: 2, budgetReached: true });
      const second = await runCorpusPdfBackfill({ log }, payload, deps);
      expect(second).toMatchObject({ members: 2, freed: 2, budgetReached: false });
    });
  });
});
