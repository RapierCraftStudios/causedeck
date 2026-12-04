import { randomUUID } from 'node:crypto';

import { schema, type Transaction } from '@causedeck/db';
import { withTestDb } from '@causedeck/db/testing';
import { createMemoryObjectStore, guardCorpusStore } from '@causedeck/storage';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { exportCorpusSnapshot, importCorpusSnapshot } from './index.ts';

async function seedJudgment(tx: Transaction): Promise<string> {
  const sha256 = randomUUID().replaceAll('-', '');
  const [row] = await tx
    .insert(schema.judgment)
    .values({
      sourceId: 'in.mhc.judgments',
      court: 'MHC',
      neutralCitation: `2026:MHC:${String(Math.floor(Math.random() * 1e6))}`,
      bench: ['Justice A'],
      judgmentDate: '2026-03-04',
      sha256,
      provenance: {
        url: 'https://open-data.example/mhc/2026.tar#a.pdf',
        fetchedAt: '2026-10-23T00:00:00.000Z',
        sha256,
        sourceId: 'in.mhc.judgments',
        sourceVersion: 'v1',
        tierUsed: 'http',
        costDollars: 0,
      },
      pageText: [{ pageNo: 1, text: 'x' }],
      redactedText: [{ pageNo: 1, text: 'x' }],
      caseTitle: 'X v. State',
    })
    .returning({ id: schema.judgment.id });
  return row?.id ?? '';
}

describe('corpus snapshot', () => {
  it('round-trips segments and embeddings without re-embedding', async () => {
    await withTestDb(async (tx) => {
      const judgmentId = await seedJudgment(tx);
      const vector = Array.from({ length: 1024 }, (_, i) => (i % 8) / 8);
      await tx.insert(schema.judgmentSegment).values([
        {
          judgmentId,
          ordinal: 1,
          role: 'facts',
          pageFrom: 1,
          pageTo: 1,
          text: 'The [A] appealed.',
          court: 'MHC',
          courtLevel: 'high',
          judgmentYear: 2026,
          embedding: vector,
          embeddingModel: 'model-v1',
        },
        {
          judgmentId,
          ordinal: 2,
          role: 'decision',
          pageFrom: 1,
          pageTo: 1,
          text: 'Appeal dismissed.',
          court: 'MHC',
          courtLevel: 'high',
          judgmentYear: 2026,
        },
      ]);
      const store = guardCorpusStore(createMemoryObjectStore());

      const manifest = await exportCorpusSnapshot('snap-1', { store, db: tx });

      expect(manifest.segments).toBeGreaterThanOrEqual(2);
      expect(manifest.embeddingModels).toContain('model-v1');
      const before = await tx
        .select()
        .from(schema.judgmentSegment)
        .where(eq(schema.judgmentSegment.judgmentId, judgmentId));
      await tx.delete(schema.judgmentSegment);

      const imported = await importCorpusSnapshot('snap-1', { store, db: tx });

      expect(imported).toBe(manifest.segments);
      const after = await tx
        .select()
        .from(schema.judgmentSegment)
        .where(eq(schema.judgmentSegment.judgmentId, judgmentId));
      expect(after.length).toBe(2);
      const byOrdinal = (rows: typeof after) => [...rows].sort((a, b) => a.ordinal - b.ordinal);
      expect(byOrdinal(after).map((r) => [r.id, r.text, r.embeddingModel])).toEqual(
        byOrdinal(before).map((r) => [r.id, r.text, r.embeddingModel]),
      );
      expect(byOrdinal(after)[0]?.embedding).toEqual(byOrdinal(before)[0]?.embedding);
      expect(byOrdinal(after)[1]?.embedding).toBeNull();
    });
  });
});
