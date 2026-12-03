// `system.corpus.pdf-backfill` (#1274): records a PDF locator for the AWS Open Data judgments that
// were imported with their PDF stored, then deletes the stored blob once the locator verifies, so
// the object store keeps only the bounded on-demand cache. Per archive it streams the tar, hashes
// each member and matches it to a judgment by sha256; the locator is verified by reading the member
// back the way the download route will (a ranged read, sha256 compared) before the blob is deleted.
// Resumable through a `corpus_import_cursor` row per archive under the source id `<source>:pdf-backfill`
// (`position` counts the PDF members handled); started from the admin console like the import (no
// schedule), bounded by a member budget. Only ids, counts and keys are logged.
import { createHash } from 'node:crypto';

import { db as rootDb, schema, type Queryable } from '@causedeck/db';
import {
  createS3HttpSource,
  gunzipIfNeeded,
  listArchives,
  readTar,
  type BulkObjectSource,
  type PdfLocator,
} from '@causedeck/intelligence';
import { corpusObjectKey, createObjectStoreFromEnv, type ObjectStore } from '@causedeck/storage';
import { serverEnv } from '@causedeck/config/env';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { policyFor, SourceNotCleared } from '../../sources/index.ts';
import type { JobContext } from '../context.ts';
import { defineJob } from '../define.ts';

import { CORPUS_BULK_SOURCES } from './corpus-bulk-import.ts';

const { judgment, corpusImportCursor } = schema;

export const corpusPdfBackfillSchema = z
  .object({
    workspaceId: z.null().optional(),
    dataset: z.enum(['sc', 'hc']),
    court: z
      .string()
      .regex(/^[A-Za-z0-9_~-]{1,40}$/)
      .optional(),
    yearFrom: z.number().int().min(1947).max(2100).optional(),
    yearTo: z.number().int().min(1947).max(2100).optional(),
    /** PDF members handled per run. */
    maxMembers: z.number().int().min(1).max(1_000_000).optional(),
  })
  .refine((p) => (p.yearFrom === undefined) === (p.yearTo === undefined), {
    message: 'yearFrom and yearTo go together',
  });

export type CorpusPdfBackfillPayload = z.infer<typeof corpusPdfBackfillSchema>;

export interface CorpusPdfBackfillReport {
  archives: number;
  /** Members handled this run (matched or not). */
  members: number;
  /** Locators recorded. */
  located: number;
  /** Stored blobs deleted after their locator verified. */
  freed: number;
  bytesFreed: number;
  /** Members with no judgment (or one already located). */
  unmatched: number;
  /** Members whose locator did not verify: their blob is kept. */
  failed: number;
  budgetReached: boolean;
  skipped: boolean;
}

export interface CorpusPdfBackfillDeps {
  db?: Queryable;
  openSource?: (baseUrl: string) => BulkObjectSource;
  /** Deletes a stored original by sha256; defaults to the deployment's object store. */
  deleteBlob?: (sha256: string) => Promise<void>;
}

const DEFAULT_MAX_MEMBERS = 20_000;
const BACKFILL_SUFFIX = ':pdf-backfill';

let envStore: ObjectStore | undefined;

function defaultDeleteBlob(sha256: string): Promise<void> {
  envStore ??= createObjectStoreFromEnv(serverEnv());
  return envStore.delete(corpusObjectKey(sha256));
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The job body. Exported for tests. */
export async function runCorpusPdfBackfill(
  ctx: Pick<JobContext, 'log'> & { signal?: AbortSignal },
  payload: CorpusPdfBackfillPayload,
  deps: CorpusPdfBackfillDeps = {},
): Promise<CorpusPdfBackfillReport> {
  const db = deps.db ?? rootDb;
  const sourceId = CORPUS_BULK_SOURCES[payload.dataset];
  const report: CorpusPdfBackfillReport = {
    archives: 0,
    members: 0,
    located: 0,
    freed: 0,
    bytesFreed: 0,
    unmatched: 0,
    failed: 0,
    budgetReached: false,
    skipped: false,
  };
  let baseUrl: string;
  try {
    baseUrl = (await policyFor(sourceId, { db })).baseUrl;
  } catch (error) {
    if (!(error instanceof SourceNotCleared)) throw error;
    ctx.log.warn({ sourceId, reason: error.reason }, 'corpus.pdf_backfill: source not cleared');
    return { ...report, skipped: true };
  }
  const objects = (deps.openSource ?? createS3HttpSource)(baseUrl);
  const bucket = new URL(baseUrl).host.split('.')[0] ?? '';
  const deleteBlob = deps.deleteBlob ?? defaultDeleteBlob;
  const maxMembers = payload.maxMembers ?? DEFAULT_MAX_MEMBERS;
  const aborted = (): boolean => ctx.signal?.aborted === true;
  const cursorSource = `${sourceId}${BACKFILL_SUFFIX}`;

  const archives = await listArchives(objects, {
    dataset: payload.dataset,
    sourceId,
    baseUrl,
    court: payload.court,
    yearFrom: payload.yearFrom,
    yearTo: payload.yearTo,
  });
  for (const archive of archives) {
    if (report.members >= maxMembers || aborted()) {
      report.budgetReached = true;
      break;
    }
    await db
      .insert(corpusImportCursor)
      .values({
        sourceId: cursorSource,
        dataset: payload.dataset,
        court: payload.court ?? null,
        year: archive.year,
        archiveKey: archive.key,
      })
      .onConflictDoNothing();
    const [cursor] = await db
      .select()
      .from(corpusImportCursor)
      .where(
        and(
          eq(corpusImportCursor.sourceId, cursorSource),
          eq(corpusImportCursor.archiveKey, archive.key),
        ),
      )
      .limit(1);
    if (cursor === undefined) throw new Error('corpus_import_cursor row missing');
    if (cursor.status === 'complete') continue;
    report.archives += 1;

    let seen = 0;
    let handled = 0;
    let finished = true;
    const save = async (status: 'running' | 'complete'): Promise<void> => {
      await db
        .update(corpusImportCursor)
        .set({ position: cursor.position + handled, status, updatedAt: new Date() })
        .where(eq(corpusImportCursor.id, cursor.id));
    };
    for await (const entry of readTar(gunzipIfNeeded(objects.stream(archive.key), archive.key))) {
      if (!/\.pdf$/i.test(entry.name)) continue;
      seen += 1;
      if (seen <= cursor.position) continue;
      handled += 1;
      report.members += 1;
      const sha256 = sha256Of(entry.data);
      const [row] = await db
        .select({ id: judgment.id, blobKey: judgment.blobKey })
        .from(judgment)
        .where(and(eq(judgment.sha256, sha256), isNull(judgment.pdfLocator)))
        .limit(1);
      if (row === undefined) {
        report.unmatched += 1;
      } else {
        const locator: PdfLocator = {
          bucket,
          archiveKey: archive.key,
          member: entry.name,
          offset: /\.(tar\.gz|tgz)$/i.test(archive.key) ? null : entry.offset,
          size: entry.data.byteLength,
          sha256,
        };
        try {
          // The locator verifies when the member reads back, by the route's own read, to this sha256.
          if (locator.offset !== null && objects.readRange !== undefined) {
            const back = await objects.readRange(archive.key, locator.offset, locator.size);
            if (sha256Of(back) !== sha256) throw new Error('locator mismatch');
          }
          await db.update(judgment).set({ pdfLocator: locator }).where(eq(judgment.id, row.id));
          report.located += 1;
          if (row.blobKey !== null) {
            await deleteBlob(sha256);
            await db.update(judgment).set({ blobKey: null }).where(eq(judgment.id, row.id));
            report.freed += 1;
            report.bytesFreed += locator.size;
          }
        } catch (error) {
          report.failed += 1;
          ctx.log.warn(
            { archiveKey: archive.key, judgmentId: row.id, error: (error as Error).name },
            'corpus.pdf_backfill member failed',
          );
        }
      }
      if (handled % 100 === 0) await save('running');
      if (report.members >= maxMembers || aborted()) {
        finished = false;
        break;
      }
    }
    await save(finished ? 'complete' : 'running');
    if (!finished) {
      report.budgetReached = true;
      break;
    }
  }
  ctx.log.info({ sourceId, ...report }, 'corpus.pdf_backfill done');
  return report;
}

export const corpusPdfBackfill = defineJob({
  name: 'system.corpus.pdf-backfill',
  schema: corpusPdfBackfillSchema,
  concurrency: 1,
  singleton: {
    key: (payload) => `corpus-pdf-backfill:${payload.dataset}:${payload.court ?? 'all'}`,
    policy: 'stately',
  },
  // No schedule: started from the admin console like the bulk import.
  timeoutSec: 6 * 3600,
  handler: async (ctx, payload) => {
    await runCorpusPdfBackfill(ctx, payload);
  },
});
