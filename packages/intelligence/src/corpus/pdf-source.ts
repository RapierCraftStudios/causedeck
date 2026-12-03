// On-demand originals of the AWS Open Data judgments (#1274). The bulk importer keeps a locator
// (bucket, archive, member, offset, size, sha256) instead of the PDF bytes; this module fetches the
// member anonymously from the dataset bucket, checks its sha256 and fills a bounded cache in the
// corpus blob store (least recently used out first, under a byte cap). It is the shared
// fetch-and-cache path: the download route, the OCR drain and the HF import (#1173) all call it.
import { createHash } from 'node:crypto';

import { schema, type Queryable } from '@causedeck/db';
import { and, asc, eq, isNotNull, ne, sql } from 'drizzle-orm';

import { createS3HttpSource } from './bulk/s3-http.ts';
import { gunzipIfNeeded, readTar } from './bulk/tar.ts';
import type { BulkObjectSource } from './bulk/types.ts';

const { judgment } = schema;

export type PdfLocator = schema.JudgmentPdfLocator;

/** The bucket is not reachable, the object is gone or the read failed: show "source unavailable". */
export class PdfSourceUnavailableError extends Error {
  override name = 'PdfSourceUnavailableError';
  constructor(reason: string) {
    super(`pdf source unavailable: ${reason}`);
  }
}

/** The fetched bytes do not hash to the locator's sha256: never served, never cached. */
export class PdfShaMismatchError extends Error {
  override name = 'PdfShaMismatchError';
  constructor() {
    super('pdf source bytes do not match the locator sha256');
  }
}

/** The anonymous HTTPS base URL of a dataset bucket (ap-south-1). */
export const bucketBaseUrl = (bucket: string): string =>
  `https://${bucket}.s3.ap-south-1.amazonaws.com/`;

export interface PdfSourceDeps {
  /** Opens a dataset bucket; defaults to anonymous HTTPS pinned to the Open Data hosts. */
  openSource?: (baseUrl: string) => BulkObjectSource;
}

/** The member's bytes, from a ranged read (plain tar) or by streaming to it (gzip), sha256-verified. */
export async function fetchLocatedPdf(
  locator: PdfLocator,
  deps: PdfSourceDeps = {},
): Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  try {
    const source = (deps.openSource ?? createS3HttpSource)(bucketBaseUrl(locator.bucket));
    if (locator.offset !== null && source.readRange !== undefined) {
      bytes = await source.readRange(locator.archiveKey, locator.offset, locator.size);
    } else {
      for await (const entry of readTar(
        gunzipIfNeeded(source.stream(locator.archiveKey), locator.archiveKey),
      )) {
        if (entry.name === locator.member) {
          bytes = entry.data;
          break;
        }
      }
    }
  } catch (error) {
    throw new PdfSourceUnavailableError(error instanceof Error ? error.name : 'read');
  }
  if (bytes === null) throw new PdfSourceUnavailableError('member missing');
  if (createHash('sha256').update(bytes).digest('hex') !== locator.sha256) {
    throw new PdfShaMismatchError();
  }
  return bytes;
}

/** The corpus blob store, as the cache sees it (keys are `corpus/<sha256>.pdf`). */
export interface PdfCacheStore {
  has(sha256: string): Promise<boolean>;
  put(sha256: string, body: Uint8Array): Promise<void>;
  delete(sha256: string): Promise<void>;
}

/** Which judgments are cached and how big; the LRU order lives here. */
export interface PdfCacheIndex {
  /** Marks the judgment as just used. */
  touch(judgmentId: string): Promise<void>;
  /**
   * Makes room for `size` bytes under `cap` by evicting the least recently used entries (through
   * `evict`, before the room is counted as free), then records the judgment as cached. Serialised,
   * so concurrent opens never sum past the cap. False when `size` alone exceeds `cap`.
   */
  reserve(
    judgmentId: string,
    size: number,
    cap: number,
    evict: (sha256: string) => Promise<void>,
  ): Promise<boolean>;
  /** Drops the record of a cached copy that was not written. */
  release(judgmentId: string): Promise<void>;
}

export interface LocatedPdfRow {
  id: string;
  sha256: string;
  locator: PdfLocator;
  /** `pdf_cached_at` is set: a cached copy should be in the store. */
  cached: boolean;
}

export type OpenedPdf = { kind: 'cached'; sha256: string } | { kind: 'bytes'; body: Uint8Array };

export interface OpenPdfDeps extends PdfSourceDeps {
  store: PdfCacheStore;
  index: PdfCacheIndex;
  /** The cache's byte cap. */
  capBytes: number;
}

/**
 * A located PDF for serving: the cached copy when there is one, else fetched, verified and (when it
 * fits the cap) cached. Throws `PdfSourceUnavailableError` / `PdfShaMismatchError`; a cache write
 * failure never fails the open.
 */
export async function openLocatedPdf(deps: OpenPdfDeps, row: LocatedPdfRow): Promise<OpenedPdf> {
  if (row.cached && (await deps.store.has(row.sha256))) {
    await deps.index.touch(row.id);
    return { kind: 'cached', sha256: row.sha256 };
  }
  const body = await fetchLocatedPdf(row.locator, deps);
  try {
    if (
      await deps.index.reserve(row.id, body.byteLength, deps.capBytes, (s) => deps.store.delete(s))
    ) {
      try {
        await deps.store.put(row.sha256, body);
      } catch (error) {
        await deps.index.release(row.id);
        throw error;
      }
    }
  } catch {
    // Served uncached: the cache is an optimisation.
  }
  return { kind: 'bytes', body };
}

/** The Postgres cache index over `judgment.pdf_cached_at` / `pdf_cache_bytes`. */
export function createPgPdfCacheIndex(db: Queryable): PdfCacheIndex {
  return {
    async touch(judgmentId) {
      await db.update(judgment).set({ pdfCachedAt: new Date() }).where(eq(judgment.id, judgmentId));
    },
    async reserve(judgmentId, size, cap, evict) {
      if (size > cap) return false;
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('corpus_pdf_cache'))`);
        const [total] = await tx
          .select({ bytes: sql<string>`coalesce(sum(${judgment.pdfCacheBytes}), 0)` })
          .from(judgment)
          .where(and(isNotNull(judgment.pdfCachedAt), ne(judgment.id, judgmentId)));
        let used = Number(total?.bytes ?? 0);
        while (used + size > cap) {
          const [oldest] = await tx
            .select({ id: judgment.id, sha256: judgment.sha256, bytes: judgment.pdfCacheBytes })
            .from(judgment)
            .where(and(isNotNull(judgment.pdfCachedAt), ne(judgment.id, judgmentId)))
            .orderBy(asc(judgment.pdfCachedAt))
            .limit(1);
          if (oldest === undefined) break;
          await evict(oldest.sha256);
          await tx
            .update(judgment)
            .set({ pdfCachedAt: null, pdfCacheBytes: null })
            .where(eq(judgment.id, oldest.id));
          used -= oldest.bytes ?? 0;
        }
        await tx
          .update(judgment)
          .set({ pdfCachedAt: new Date(), pdfCacheBytes: size })
          .where(eq(judgment.id, judgmentId));
        return true;
      });
    },
    async release(judgmentId) {
      await db
        .update(judgment)
        .set({ pdfCachedAt: null, pdfCacheBytes: null })
        .where(eq(judgment.id, judgmentId));
    },
  };
}
