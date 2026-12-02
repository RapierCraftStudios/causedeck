import { createHash } from 'node:crypto';

import type { Queryable } from '@causedeck/db';
import { describe, expect, it, vi } from 'vitest';

import type { BulkObjectSource } from '../bulk/types.ts';

import { backfillJudgmentPdf, fetchPdfByCnr, pdfMatchesText } from './backfill.ts';

const BLOCK = 512;

/** A one-entry-per-file ustar archive. */
function tar(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Buffer[] = [];
  for (const f of files) {
    const head = Buffer.alloc(BLOCK);
    head.write(f.name, 0, 'utf8');
    head.write(`${f.data.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    head.write('0', 156, 'ascii');
    parts.push(head, Buffer.from(f.data), Buffer.alloc((BLOCK - (f.data.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

const CNR = 'KAHC010012342019';
const PDF = new TextEncoder().encode('%PDF-1.4 the real judgment of the appeal');
const PDF_SHA = createHash('sha256').update(PDF).digest('hex');
const META_KEY = 'metadata/parquet/year=2019/court=29_3/bench=hcbg/metadata.parquet';
const TAR_KEY = 'data/tar/year=2019/court=29_3/bench=hcbg/judgments.tar';

const BODY =
  'The appellant challenged the order of the tribunal regarding the quarry licence. ' +
  'The tribunal had cancelled the licence without hearing. The appeal is allowed and remanded.';

function bucket(
  entries = [
    { name: 'other.pdf', data: new Uint8Array([1]) },
    { name: 'a/b.pdf', data: PDF },
  ],
) {
  const archive = tar(entries);
  const objects: BulkObjectSource = {
    list: (prefix) =>
      Promise.resolve(
        [META_KEY, TAR_KEY, 'metadata/parquet/year=2018/x/metadata.parquet'].filter((k) =>
          k.startsWith(prefix),
        ),
      ),
    read: () => Promise.resolve(new Uint8Array()),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *stream() {
      yield archive.subarray(0, 700);
      yield archive.subarray(700);
    },
  };
  const parquet = vi.fn(() =>
    Promise.resolve([
      { cnr: 'OTHER', path: 'other.pdf' },
      { cnr: CNR.toLowerCase(), path: 'x/y/b.pdf' },
    ]),
  );
  return { objects, parquet };
}

const pendingRow = {
  id: 'j1',
  cnr: CNR,
  pinpointState: 'pending-pdf',
  judgmentDate: '2019-05-06',
  bench: [],
  redactedText: [{ pageNo: 1, text: BODY, source: 'text' }],
  titleMasked: false,
  sensitiveCategory: null,
  maskReason: null,
  provenance: { url: 'https://hf/x', sha256: 'texthash' },
};

/** `select` answers come from the queue in call order; updates and inserts are recorded. */
function fakeDb(selects: unknown[][]) {
  const updates: Record<string, unknown>[] = [];
  const inserts: unknown[] = [];
  const queue = [...selects];
  const db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve(queue.shift() ?? []) }) }),
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: () => {
          updates.push(v);
          return Promise.resolve();
        },
      }),
    }),
    insert: () => ({
      values: (v: unknown) => ({
        onConflictDoNothing: () => {
          inserts.push(v);
          return Promise.resolve();
        },
      }),
    }),
  };
  return { db: db as unknown as Queryable, updates, inserts };
}

const pdfPages = (text: string) => () =>
  Promise.resolve([
    { pageNo: 1, text },
    { pageNo: 2, text: 'Page two. ' + text },
  ]);

describe('fetchPdfByCnr', () => {
  it('maps the CNR to its archive entry through the metadata and returns the PDF bytes', async () => {
    const { objects, parquet } = bucket();
    const bytes = await fetchPdfByCnr(objects, { cnr: CNR, year: 2019 }, parquet);
    expect(Buffer.from(bytes ?? []).toString()).toBe(Buffer.from(PDF).toString());
    expect(parquet).toHaveBeenCalledTimes(1);
  });

  it('returns null for an unknown CNR, a year without metadata or a missing entry', async () => {
    const { objects, parquet } = bucket();
    expect(await fetchPdfByCnr(objects, { cnr: 'NOPE', year: 2019 }, parquet)).toBeNull();
    expect(await fetchPdfByCnr(objects, { cnr: CNR, year: 2017 }, parquet)).toBeNull();
    const missing = bucket([{ name: 'other.pdf', data: new Uint8Array([1]) }]);
    expect(
      await fetchPdfByCnr(missing.objects, { cnr: CNR, year: 2019 }, missing.parquet),
    ).toBeNull();
  });
});

describe('pdfMatchesText', () => {
  it('accepts the same decision and rejects another one', () => {
    expect(pdfMatchesText([BODY, 'more text'], [BODY])).toBe(true);
    expect(pdfMatchesText(['Completely unrelated sentence about maritime salvage.'], [BODY])).toBe(
      false,
    );
    expect(pdfMatchesText([BODY], ['a b c'])).toBe(false);
  });
});

describe('backfillJudgmentPdf', () => {
  it('stores the PDF pages, sets verified and resets segmentation; a second run is a no-op', async () => {
    const { objects, parquet } = bucket();
    const { db, updates } = fakeDb([[pendingRow], []]);
    const put = vi.fn(() => Promise.resolve());
    const out = await backfillJudgmentPdf(
      { db, objects, parquet, readPdf: pdfPages(BODY), blobs: { put } },
      'j1',
    );
    expect(out).toEqual({ status: 'verified', judgmentId: 'j1', pages: 2 });
    expect(put).toHaveBeenCalledWith(`corpus/${PDF_SHA}.pdf`, expect.anything(), 'application/pdf');
    expect(updates[0]).toMatchObject({
      pinpointState: 'verified',
      sha256: PDF_SHA,
      blobKey: `corpus/${PDF_SHA}.pdf`,
      segmentedRedactionVersion: 0,
      enrichedRedactionVersion: 0,
    });
    expect((updates[0]?.['pageText'] as unknown[]).length).toBe(2);
    expect((updates[0]?.['redactedText'] as { pageNo: number }[]).map((p) => p.pageNo)).toEqual([
      1, 2,
    ]);

    const again = fakeDb([[{ ...pendingRow, pinpointState: 'verified' }]]);
    expect(
      await backfillJudgmentPdf({ db: again.db, objects, parquet, readPdf: pdfPages(BODY) }, 'j1'),
    ).toMatchObject({ status: 'skipped', reason: 'not-pending' });
    expect(again.updates).toEqual([]);
  });

  it('does not store a PDF whose sha256 is already another judgment; it records the CNR there', async () => {
    const { objects, parquet } = bucket();
    const { db, updates } = fakeDb([[pendingRow], [{ id: 'j9', cnr: null }]]);
    const out = await backfillJudgmentPdf({ db, objects, parquet, readPdf: pdfPages(BODY) }, 'j1');
    expect(out).toEqual({ status: 'duplicate', judgmentId: 'j1', existingId: 'j9' });
    expect(updates).toEqual([{ cnr: CNR }]);
  });

  it('keeps the row pending when the PDF is another decision', async () => {
    const { objects, parquet } = bucket();
    const { db, updates } = fakeDb([[pendingRow], []]);
    const out = await backfillJudgmentPdf(
      { db, objects, parquet, readPdf: pdfPages('Maritime salvage of the vessel off the coast.') },
      'j1',
    );
    expect(out.status).toBe('mismatch');
    expect(updates).toEqual([]);
  });

  it('keeps the row pending, without throwing, for an unreadable PDF, an unknown CNR or no CNR', async () => {
    const { objects, parquet } = bucket();
    const bad = fakeDb([[pendingRow], []]);
    const unreadable = () => Promise.reject(new Error('bad pdf'));
    expect(
      (await backfillJudgmentPdf({ db: bad.db, objects, parquet, readPdf: unreadable }, 'j1'))
        .status,
    ).toBe('unreadable');
    const unknown = fakeDb([[{ ...pendingRow, cnr: 'NOPE' }]]);
    expect(await backfillJudgmentPdf({ db: unknown.db, objects, parquet }, 'j1')).toMatchObject({
      reason: 'not-found',
    });
    const none = fakeDb([[{ ...pendingRow, cnr: null }]]);
    expect(await backfillJudgmentPdf({ db: none.db, objects, parquet }, 'j1')).toMatchObject({
      reason: 'no-cnr',
    });
    expect([bad, unknown, none].flatMap((d) => d.updates)).toEqual([]);
  });
});
