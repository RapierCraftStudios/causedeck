// `system.corpus.pdf-backfill` (#1173, D-053): fetches the original PDF of one HF-imported judgment
// (pinpoint_state `pending-pdf`) from the AWS Open Data buckets and replaces its text-only page with
// the PDF's pages, so its pinpoints become `verified`. Started by the copilot and draft citation paths
// the first time they cite such a judgment, never on a schedule. The AWS source must be cleared
// (`policyFor`); an uncleared source, an unfound PDF or a mismatching one leaves the row pending.
// Only ids, statuses and counts are logged.
import { serverEnv } from '@causedeck/config/env';
import { db as rootDb, type Queryable } from '@causedeck/db';
import {
  backfillJudgmentPdf,
  createS3HttpSource,
  type BulkObjectSource,
  type CorpusBlobStore,
  type HfBackfillOutcome,
} from '@causedeck/intelligence';
import { corpusObjectKey, createObjectStoreFromEnv, type ObjectStore } from '@causedeck/storage';
import { z } from 'zod';

import { policyFor, SourceNotCleared } from '../../sources/index.ts';
import type { JobContext } from '../context.ts';
import { defineJob } from '../define.ts';
import { getProducer } from '../producer.ts';

import { queueCorpusDrain, type CorpusDrainJob } from './corpus-segment.ts';

const JOB_NAME = 'system.corpus.pdf-backfill';

/** The AWS sources tried in order: the High Court dataset holds most HF rows. */
const PDF_SOURCES = ['aws-open-data-hc', 'aws-open-data-sc'] as const;

export const corpusPdfBackfillSchema = z.object({
  workspaceId: z.null().optional(),
  judgmentId: z.uuid(),
});

export type CorpusPdfBackfillPayload = z.infer<typeof corpusPdfBackfillSchema>;

export type CorpusPdfBackfillReport = { skipped: boolean; outcome: HfBackfillOutcome | null };

export interface CorpusPdfBackfillDeps {
  db?: Queryable;
  openSource?: (baseUrl: string) => BulkObjectSource;
  blobs?: CorpusBlobStore | null;
  enqueue?: (name: CorpusDrainJob) => Promise<unknown>;
}

let envStore: ObjectStore | undefined;

/** The deployment's object store, writing originals at `corpus/<sha256>.pdf` (ADR 0006). */
function defaultBlobs(): CorpusBlobStore {
  return {
    put: (key, body, contentType) => {
      const sha = /^corpus\/([0-9a-f]{64})\.pdf$/.exec(key)?.[1] ?? '';
      envStore ??= createObjectStoreFromEnv(serverEnv());
      return envStore.put({ key: corpusObjectKey(sha), body, contentType });
    },
  };
}

/** The job body. Exported for tests. */
export async function runCorpusPdfBackfill(
  ctx: Pick<JobContext, 'log'>,
  payload: CorpusPdfBackfillPayload,
  deps: CorpusPdfBackfillDeps = {},
): Promise<CorpusPdfBackfillReport> {
  const db = deps.db ?? rootDb;
  let outcome: HfBackfillOutcome | null = null;
  let cleared = 0;
  for (const sourceId of PDF_SOURCES) {
    let baseUrl: string;
    try {
      baseUrl = (await policyFor(sourceId, { db })).baseUrl;
    } catch (error) {
      if (!(error instanceof SourceNotCleared)) throw error;
      ctx.log.warn({ sourceId, reason: error.reason }, 'corpus.pdf_backfill: source not cleared');
      continue;
    }
    cleared += 1;
    outcome = await backfillJudgmentPdf(
      {
        db,
        objects: (deps.openSource ?? createS3HttpSource)(baseUrl),
        blobs: deps.blobs === undefined ? defaultBlobs() : deps.blobs,
      },
      payload.judgmentId,
    );
    if (outcome.status !== 'skipped' || outcome.reason !== 'not-found') break;
  }
  if (cleared === 0) return { skipped: true, outcome: null };
  ctx.log.info(
    { judgmentId: payload.judgmentId, status: outcome?.status },
    'corpus.pdf_backfill done',
  );
  // New pages: the segment drain rebuilds the segments and facets from them.
  if (outcome?.status === 'verified') {
    await queueCorpusDrain(ctx, 'system.corpus.segment', deps.enqueue, {
      judgmentId: payload.judgmentId,
    });
  }
  return { skipped: false, outcome };
}

export const corpusPdfBackfill = defineJob({
  name: JOB_NAME,
  schema: corpusPdfBackfillSchema,
  concurrency: 1,
  // One run per judgment: a second citation while one is queued or running is a no-op.
  singleton: { key: (payload) => `corpus-pdf-backfill:${payload.judgmentId}`, policy: 'stately' },
  // No schedule: started by the citation paths.
  timeoutSec: 30 * 60,
  handler: async (ctx, payload) => {
    await runCorpusPdfBackfill(ctx, payload);
  },
});

/**
 * Queue a backfill per judgment id. Through the producer, not the registry (the registry imports every
 * definition). Best effort: a queue failure never fails the answer or draft that cited the judgment.
 */
export async function enqueuePdfBackfill(judgmentIds: readonly string[]): Promise<void> {
  const ids = [...new Set(judgmentIds)];
  if (ids.length === 0) return;
  try {
    const sender = await getProducer();
    await Promise.all(
      ids.map((judgmentId) =>
        sender.send(
          JOB_NAME,
          { judgmentId },
          { singletonKey: `corpus-pdf-backfill:${judgmentId}` },
        ),
      ),
    );
  } catch {
    // The next citation of the judgment queues it again.
  }
}
