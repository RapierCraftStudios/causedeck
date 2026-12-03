// The optional public-corpus object store (#1275, D-009). `CORPUS_STORAGE_PROVIDER=same` (default)
// returns the main store unchanged. `s3` builds a second S3-compatible store (Cloudflare R2,
// Backblaze B2) that may sit outside India, so it is wrapped by a guard: only corpus originals
// (`corpus/<sha256>.pdf`) and corpus snapshot parts (`corpus-export/...`) can pass; a workspace key
// (uploads, captures, drafts, exports, backups) is refused before any request is made.
import type { Secret } from '@causedeck/config/env';

import { isCorpusExportKey, isCorpusObjectKey, type ObjectKey } from './keys.ts';
import type { ObjectStore } from './provider.ts';
import { createS3ObjectStore, StorageConfigError } from './s3-provider.ts';

/** The env keys `createCorpusObjectStoreFromEnv` reads (a subset of `ServerEnv`). */
export interface CorpusStorageEnv {
  CORPUS_STORAGE_PROVIDER: 'same' | 's3';
  CORPUS_S3_ENDPOINT?: string | undefined;
  CORPUS_S3_REGION?: string | undefined;
  CORPUS_S3_BUCKET?: string | undefined;
  CORPUS_S3_ACCESS_KEY?: Secret | undefined;
  CORPUS_S3_SECRET_KEY?: Secret | undefined;
}

/** True for a key the corpus store may hold. */
export const isCorpusStoreKey = (raw: string): boolean =>
  isCorpusObjectKey(raw) || isCorpusExportKey(raw);

function assertCorpusKey(key: string): void {
  if (!isCorpusStoreKey(key)) {
    throw new StorageConfigError('the corpus store holds public corpus objects only');
  }
}

/** Wrap `inner` so every keyed operation refuses a non-corpus key before reaching it. */
export function guardCorpusStore(inner: ObjectStore): ObjectStore {
  return {
    put: (input) => {
      assertCorpusKey(input.key);
      return inner.put(input);
    },
    putStream: (input) => {
      assertCorpusKey(input.key);
      return inner.putStream(input);
    },
    get: (key: ObjectKey) => {
      assertCorpusKey(key);
      return inner.get(key);
    },
    getStream: (key: ObjectKey) => {
      assertCorpusKey(key);
      return inner.getStream(key);
    },
    head: (key: ObjectKey) => {
      assertCorpusKey(key);
      return inner.head(key);
    },
    delete: (key: ObjectKey) => {
      assertCorpusKey(key);
      return inner.delete(key);
    },
    // Listing is by workspace prefix; the corpus store has no workspaces.
    list: () => Promise.reject(new StorageConfigError('the corpus store has no workspaces')),
    presignPut: (input) => {
      assertCorpusKey(input.key);
      return inner.presignPut(input);
    },
    presignGet: (key: ObjectKey, options) => {
      assertCorpusKey(key);
      return inner.presignGet(key, options);
    },
    ping: () => inner.ping(),
  };
}

/** `same` returns `main`; `s3` returns the guarded corpus store. */
export function createCorpusObjectStoreFromEnv(
  env: CorpusStorageEnv,
  main: ObjectStore,
): ObjectStore {
  if (env.CORPUS_STORAGE_PROVIDER === 'same') return main;
  const { CORPUS_S3_BUCKET: bucket, CORPUS_S3_ACCESS_KEY: accessKey } = env;
  const secretKey = env.CORPUS_S3_SECRET_KEY;
  if (bucket === undefined || accessKey === undefined || secretKey === undefined) {
    throw new StorageConfigError('CORPUS_STORAGE_PROVIDER=s3 needs a bucket and access keys');
  }
  return guardCorpusStore(
    createS3ObjectStore({
      ...(env.CORPUS_S3_ENDPOINT === undefined ? {} : { endpoint: env.CORPUS_S3_ENDPOINT }),
      region: env.CORPUS_S3_REGION ?? 'auto',
      bucket,
      accessKey,
      secretKey,
      allowPublicCorpusEndpoint: true,
    }),
  );
}
