// The app's object store (#217): MinIO or AWS S3 from `STORAGE_PROVIDER` / `S3_*`, built once per
// process. `createObjectStoreFromEnv` refuses Cloudflare R2 and non-India regions. Server-only.
// `corpusStore()` (#1275) is the public-corpus store: the same store unless `CORPUS_STORAGE_PROVIDER=s3`.
import {
  createCorpusObjectStoreFromEnv,
  createObjectStoreFromEnv,
  type ObjectStore,
} from '@causedeck/storage';

import { serverEnv } from './env.ts';

let store: ObjectStore | undefined;
let corpus: ObjectStore | undefined;

export function objectStore(): ObjectStore {
  return (store ??= createObjectStoreFromEnv(serverEnv()));
}

/** Public corpus objects only (`corpus/<sha256>.pdf`, snapshots); never client data. */
export function corpusStore(): ObjectStore {
  return (corpus ??= createCorpusObjectStoreFromEnv(serverEnv(), objectStore()));
}
