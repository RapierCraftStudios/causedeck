// On-demand PDF backfill for HF-imported judgments (#1173, D-053, #1169 item 5). An HF row has the
// dataset's text but no page numbers (`pinpoint_state = pending-pdf`). The first time a copilot answer
// or draft cites it, this finds the original PDF in the Dattam Labs AWS bucket (the CNR is looked up in
// the archives' metadata Parquet, which names the archive entry), reads its pages through the same
// code as `storeJudgment` (sha256 dedupe, text layer, redaction, blob upload), checks that the PDF is
// the same decision as the stored text and only then replaces the row's pages and sets `verified`.
// A PDF that cannot be found, read or matched leaves the row pending; nothing here throws for those.
import { createHash } from 'node:crypto';

import { schema, type Queryable } from '@causedeck/db';
import { and, eq, ne } from 'drizzle-orm';

import { coverage, DEFAULT_MIN_PAGE_CHARS } from '../../text/quality.ts';
import type { BulkObjectSource } from '../bulk/types.ts';
import { METADATA_COLUMNS, rowEntryName } from '../bulk/metadata.ts';
import { readParquetRows } from '../bulk/parquet.ts';
import { gunzipIfNeeded, readTar } from '../bulk/tar.ts';
import { readJudgmentPages, storeOriginalPdf, type StoreDeps } from '../ingest.ts';
import { redactJudgment } from '../redact/index.ts';

const { judgment, corpusOcrQueue } = schema;

const METADATA_ROOT = 'metadata/parquet/';
const DATA_ROOT = 'data/tar/';

/** Metadata Parquet files read per lookup; a CNR not found within them stays pending. */
export const BACKFILL_MAX_METADATA_FILES = 400;

/** Share of the stored text's distinct words that the PDF text must contain. */
export const BACKFILL_MIN_OVERLAP = 0.6;

const sameCnr = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.trim().toUpperCase() === b.trim().toUpperCase();

/** Words of at least four letters, lower-cased: enough to tell two decisions apart. */
const wordsOf = (texts: readonly string[]): Set<string> =>
  new Set(
    texts
      .join(' ')
      .toLowerCase()
      .match(/\p{L}{4,}/gu) ?? [],
  );

/** Whether the PDF text is the stored decision: most of the stored text's words occur in it. */
export function pdfMatchesText(
  pdfPages: readonly string[],
  storedPages: readonly string[],
): boolean {
  const stored = wordsOf(storedPages);
  if (stored.size === 0) return false;
  const pdf = wordsOf(pdfPages);
  let shared = 0;
  for (const word of stored) if (pdf.has(word)) shared += 1;
  return shared / stored.size >= BACKFILL_MIN_OVERLAP;
}

/**
 * The PDF of one CNR: the metadata Parquet files (under the decision year when known) are read for the
 * row with that CNR, whose path names the entry, and the tar archives beside the metadata are streamed
 * to that entry. Null when no file has the CNR or the entry is missing.
 */
export async function fetchPdfByCnr(
  objects: BulkObjectSource,
  lookup: { cnr: string; year?: number | null | undefined },
  parquet: typeof readParquetRows = readParquetRows,
): Promise<Uint8Array | null> {
  const prefix =
    lookup.year === null || lookup.year === undefined
      ? METADATA_ROOT
      : `${METADATA_ROOT}year=${String(lookup.year)}/`;
  const files = (await objects.list(prefix))
    .filter((key) => key.endsWith('/metadata.parquet'))
    .sort()
    .slice(0, BACKFILL_MAX_METADATA_FILES);
  for (const key of files) {
    let rows;
    try {
      rows = await parquet(await objects.read(key), METADATA_COLUMNS);
    } catch {
      continue;
    }
    const hit = rows.find((row) => sameCnr(row['cnr'], lookup.cnr));
    const entry = hit === undefined ? null : rowEntryName(hit);
    if (entry === null) continue;
    const dir = key.slice(METADATA_ROOT.length, key.length - 'metadata.parquet'.length);
    for (const archive of await objects.list(`${DATA_ROOT}${dir}`)) {
      if (!/\.(tar|tar\.gz|tgz)$/i.test(archive)) continue;
      for await (const item of readTar(gunzipIfNeeded(objects.stream(archive), archive))) {
        if (item.name.split('/').pop() === entry) return item.data;
      }
    }
  }
  return null;
}

export interface HfBackfillDeps extends StoreDeps {
  db: Queryable;
  objects: BulkObjectSource;
  /** Reads the metadata Parquet; defaults to `hyparquet`. */
  parquet?: typeof readParquetRows;
}

export type HfBackfillOutcome =
  | { status: 'verified'; judgmentId: string; pages: number }
  /** The PDF's sha256 is another judgment's: nothing is inserted; the CNR is recorded on it. */
  | { status: 'duplicate'; judgmentId: string; existingId: string }
  | { status: 'skipped'; judgmentId: string; reason: 'not-pending' | 'no-cnr' | 'not-found' }
  | { status: 'unreadable'; judgmentId: string }
  | { status: 'mismatch'; judgmentId: string };

/** Backfill the pages of one pending-pdf judgment; see the file header. */
export async function backfillJudgmentPdf(
  deps: HfBackfillDeps,
  judgmentId: string,
): Promise<HfBackfillOutcome> {
  const [row] = await deps.db
    .select({
      id: judgment.id,
      cnr: judgment.cnr,
      pinpointState: judgment.pinpointState,
      judgmentDate: judgment.judgmentDate,
      bench: judgment.bench,
      redactedText: judgment.redactedText,
      titleMasked: judgment.titleMasked,
      sensitiveCategory: judgment.sensitiveCategory,
      maskReason: judgment.maskReason,
      provenance: judgment.provenance,
    })
    .from(judgment)
    .where(eq(judgment.id, judgmentId))
    .limit(1);
  if (row?.pinpointState !== 'pending-pdf') {
    return { status: 'skipped', judgmentId, reason: 'not-pending' };
  }
  if (row.cnr === null) return { status: 'skipped', judgmentId, reason: 'no-cnr' };

  const year = row.judgmentDate === null ? null : Number(row.judgmentDate.slice(0, 4));
  const bytes = await fetchPdfByCnr(deps.objects, { cnr: row.cnr, year }, deps.parquet);
  if (bytes === null) return { status: 'skipped', judgmentId, reason: 'not-found' };
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  // The same dedupe key as `storeJudgment`: a PDF already stored is not stored twice.
  const [existing] = await deps.db
    .select({ id: judgment.id, cnr: judgment.cnr })
    .from(judgment)
    .where(and(eq(judgment.sha256, sha256), ne(judgment.id, judgmentId)))
    .limit(1);
  if (existing !== undefined) {
    if (existing.cnr === null) {
      await deps.db.update(judgment).set({ cnr: row.cnr }).where(eq(judgment.id, existing.id));
    }
    return { status: 'duplicate', judgmentId, existingId: existing.id };
  }

  const pages = await readJudgmentPages(deps, bytes);
  if (pages === null || pages.length === 0) return { status: 'unreadable', judgmentId };
  const redacted = redactJudgment({ pages, bench: row.bench });
  const stored = (row.redactedText ?? []).map((p) => p.text);
  if (
    !pdfMatchesText(
      redacted.pages.map((p) => p.text),
      stored,
    )
  ) {
    return { status: 'mismatch', judgmentId };
  }

  const blobKey = await storeOriginalPdf(deps, sha256, bytes);
  await deps.db
    .update(judgment)
    .set({
      sha256,
      blobKey,
      provenance: { ...row.provenance, sha256 },
      pageText: pages,
      redactedText: redacted.pages,
      titleMasked: row.titleMasked || redacted.titleMasked,
      redactionVersion: redacted.redactionVersion,
      sensitiveCategory: row.sensitiveCategory ?? redacted.sensitiveCategory,
      maskReason: row.maskReason ?? redacted.maskReason,
      pinpointState: 'verified',
      // Page numbers changed: segments and facets are rebuilt from the new pages.
      segmentVersion: 0,
      segmentedRedactionVersion: 0,
      enrichVersion: 0,
      enrichedRedactionVersion: 0,
    })
    .where(and(eq(judgment.id, judgmentId), eq(judgment.pinpointState, 'pending-pdf')));
  const blank = pages.filter((p) => coverage(p.text) < DEFAULT_MIN_PAGE_CHARS);
  if (blank.length > 0) {
    await deps.db
      .insert(corpusOcrQueue)
      .values(blank.map((p) => ({ judgmentId, pageNo: p.pageNo })))
      .onConflictDoNothing();
  }
  return { status: 'verified', judgmentId, pages: pages.length };
}
