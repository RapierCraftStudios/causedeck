// Corpus snapshots (#1275): the public, already-redacted judgment segments with their embeddings,
// written as NDJSON parts to the corpus object store so a new server can load the corpus without
// re-embedding. Public data only: the parts live under `corpus-export/<snapshot-id>/` and the store
// refuses anything else. Import expects the `judgment` rows to exist already (segments reference them).
import { schema, type Queryable, db as appDb } from '@causedeck/db';
import { corpusExportKey, type ObjectStore } from '@causedeck/storage';
import { asc, gt, inArray } from 'drizzle-orm';

const NDJSON = 'application/x-ndjson';
const ROWS_PER_PART = 1000;
const INSERT_BATCH = 200;

// Every column but the generated `search_tsv`, which the database recomputes on insert.
const COLUMNS = {
  id: schema.judgmentSegment.id,
  judgmentId: schema.judgmentSegment.judgmentId,
  ordinal: schema.judgmentSegment.ordinal,
  role: schema.judgmentSegment.role,
  pageFrom: schema.judgmentSegment.pageFrom,
  pageTo: schema.judgmentSegment.pageTo,
  text: schema.judgmentSegment.text,
  court: schema.judgmentSegment.court,
  courtLevel: schema.judgmentSegment.courtLevel,
  judgmentYear: schema.judgmentSegment.judgmentYear,
  embedding: schema.judgmentSegment.embedding,
  embeddingModel: schema.judgmentSegment.embeddingModel,
};
type SegmentLine = typeof schema.judgmentSegment.$inferInsert & { id: string };

export interface CorpusSnapshotManifest {
  version: 1;
  snapshotId: string;
  segments: number;
  parts: string[];
  embeddingModels: string[];
}

export interface CorpusSnapshotDeps {
  store: ObjectStore;
  db?: Queryable;
}

const MANIFEST_PART = 'manifest';

const toNdjson = (lines: readonly unknown[]): Uint8Array =>
  new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

const fromNdjson = <T>(body: Uint8Array): T[] =>
  new TextDecoder()
    .decode(body)
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);

/** Write every judgment segment (text, pages, embedding, model) to `corpus-export/<snapshotId>/`. */
export async function exportCorpusSnapshot(
  snapshotId: string,
  { store, db = appDb }: CorpusSnapshotDeps,
): Promise<CorpusSnapshotManifest> {
  const seg = schema.judgmentSegment;
  const parts: string[] = [];
  const models = new Set<string>();
  let total = 0;
  let after: string | undefined;
  for (;;) {
    const rows = await db
      .select(COLUMNS)
      .from(seg)
      .where(after === undefined ? undefined : gt(seg.id, after))
      .orderBy(asc(seg.id))
      .limit(ROWS_PER_PART);
    if (rows.length === 0) break;
    for (const row of rows) if (row.embeddingModel !== null) models.add(row.embeddingModel);
    const part = `segments-${String(parts.length + 1).padStart(5, '0')}`;
    await store.put({
      key: corpusExportKey(snapshotId, part),
      body: toNdjson(rows),
      contentType: NDJSON,
    });
    parts.push(part);
    total += rows.length;
    after = rows[rows.length - 1]?.id;
    if (rows.length < ROWS_PER_PART) break;
  }
  const manifest: CorpusSnapshotManifest = {
    version: 1,
    snapshotId,
    segments: total,
    parts,
    embeddingModels: [...models].sort(),
  };
  await store.put({
    key: corpusExportKey(snapshotId, MANIFEST_PART),
    body: toNdjson([manifest]),
    contentType: NDJSON,
  });
  return manifest;
}

/** Load a snapshot's segments, embeddings included; segments with the same id are replaced. Returns the count. */
export async function importCorpusSnapshot(
  snapshotId: string,
  { store, db = appDb }: CorpusSnapshotDeps,
): Promise<number> {
  const seg = schema.judgmentSegment;
  const manifestObject = await store.get(corpusExportKey(snapshotId, MANIFEST_PART));
  const [manifest] = fromNdjson<CorpusSnapshotManifest>(manifestObject.body);
  if (manifest?.version !== 1) throw new Error('unsupported corpus snapshot manifest');
  let imported = 0;
  for (const part of manifest.parts) {
    const object = await store.get(corpusExportKey(snapshotId, part));
    const lines = fromNdjson<SegmentLine>(object.body);
    for (let i = 0; i < lines.length; i += INSERT_BATCH) {
      const batch = lines.slice(i, i + INSERT_BATCH);
      // The app role may insert and delete segments but not update their text, so replace by id.
      await db.transaction(async (tx) => {
        await tx.delete(seg).where(
          inArray(
            seg.id,
            batch.map((row) => row.id),
          ),
        );
        await tx.insert(seg).values(batch);
      });
      imported += batch.length;
    }
  }
  return imported;
}
