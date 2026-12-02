import type { Queryable } from '@causedeck/db';
import type { BulkObjectSource } from '@causedeck/intelligence';
import { describe, expect, it, vi } from 'vitest';

const backfill = vi.hoisted(() => vi.fn());
vi.mock('@causedeck/intelligence', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  backfillJudgmentPdf: backfill,
}));

import {
  corpusPdfBackfill,
  corpusPdfBackfillSchema,
  runCorpusPdfBackfill,
} from './corpus-pdf-backfill.ts';

const log = { info: vi.fn(), warn: vi.fn() } as never;
const ID = '11111111-1111-4111-8111-111111111111';

/** `policyFor` reads one `source` row; every other select (the judgment) answers `judgmentRows`. */
const dbWith = (
  source: Record<string, unknown> | undefined,
  judgmentRows: unknown[] = [],
): Queryable =>
  ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: () =>
            Promise.resolve(
              (table as { _?: { name?: string } })._?.name === 'source' || judgmentRows.length === 0
                ? source
                  ? [source]
                  : []
                : judgmentRows,
            ),
        }),
      }),
    }),
  }) as unknown as Queryable;

const clearedRow = {
  id: 'aws-open-data-hc',
  kind: 'corpus',
  baseUrl: 'https://indian-high-court-judgments.s3.ap-south-1.amazonaws.com/',
  accessMode: 'A0',
  termsStatus: 'cleared',
  counselStatus: 'cleared',
  clearedAt: new Date('2026-11-01T00:00:00Z'),
  killSwitch: false,
  rateLimitPerMinute: 1,
  retentionDays: 30,
  residency: 'in',
  dataClass: 'mixed',
  maxTier: 'http',
  maxCostDollars: '0',
  captchaBulkCleared: false,
  updatedAt: new Date('2026-11-01T00:00:00Z'),
};

describe('system.corpus.pdf-backfill', () => {
  it('has no schedule and runs once per judgment', () => {
    expect(corpusPdfBackfill.name).toBe('system.corpus.pdf-backfill');
    expect('schedule' in corpusPdfBackfill && corpusPdfBackfill.schedule).toBeFalsy();
    expect(corpusPdfBackfill.singleton?.key({ judgmentId: ID })).toBe(`corpus-pdf-backfill:${ID}`);
    expect(corpusPdfBackfillSchema.safeParse({ judgmentId: 'x' }).success).toBe(false);
    expect(corpusPdfBackfillSchema.safeParse({ judgmentId: ID }).success).toBe(true);
  });

  it('is skipped, reading nothing, while no AWS source is cleared', async () => {
    const openSource = vi.fn();
    const enqueue = vi.fn();
    const out = await runCorpusPdfBackfill(
      { log },
      { judgmentId: ID },
      {
        db: dbWith(undefined),
        openSource: openSource as unknown as () => BulkObjectSource,
        enqueue,
      },
    );
    expect(out).toEqual({ skipped: true, outcome: null });
    expect(openSource).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('queues the segment drain once a row is verified, and not for a pending one', async () => {
    const enqueue = vi.fn(() => Promise.resolve());
    const deps = {
      db: dbWith(clearedRow),
      openSource: (() => ({})) as unknown as () => BulkObjectSource,
      blobs: null,
      enqueue,
    };
    backfill.mockResolvedValueOnce({ status: 'verified', judgmentId: ID, pages: 3 });
    const done = await runCorpusPdfBackfill({ log }, { judgmentId: ID }, deps);
    expect(done).toMatchObject({ skipped: false, outcome: { status: 'verified' } });
    expect(enqueue).toHaveBeenCalledWith('system.corpus.segment');

    enqueue.mockClear();
    backfill.mockResolvedValue({ status: 'mismatch', judgmentId: ID });
    await runCorpusPdfBackfill({ log }, { judgmentId: ID }, deps);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
