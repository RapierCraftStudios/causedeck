# Processors and data residency

Where CauseDeck data is stored, and what each store may hold.

## Object stores

| Store | Config | Holds | Residency |
|---|---|---|---|
| Main store (MinIO on the VPS, or AWS S3 ap-south-1) | `STORAGE_PROVIDER`, `S3_*` | Client data: uploads, captures, drafts, workspace exports, document pages | India only (D-009). The store refuses non-India regions and Cloudflare R2 |
| Corpus store (optional) | `CORPUS_STORAGE_PROVIDER=s3`, `CORPUS_S3_*` | **Public corpus data only**: the corpus PDF cache (`corpus/<sha256>.pdf`) and corpus snapshots (`corpus-export/...`: redacted text, segments, embeddings), all derived from public CC-BY or official sources | Any region. Cloudflare R2 or Backblaze B2 free tier |
| Database backups (WAL-G) | `WALG_*` | Encrypted database backups | India only (D-009); not part of the corpus store |

With `CORPUS_STORAGE_PROVIDER=same` (the default) the corpus shares the main store.

## Corpus store guard

The corpus store accepts only corpus keys. A workspace key (`ws/<workspace>/...`: uploads, captures, drafts, exports) is refused before any request is made (`packages/storage/src/corpus-store.ts`, enforced by `packages/storage/src/__tests__/corpus-store.test.ts`). Client data is therefore never sent to a processor outside India through this path.
