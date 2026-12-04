// The public-corpus store guard (#1275): `same` is the main store; `s3` accepts corpus keys only and
// never lets a workspace blob (upload, capture, draft, export, backup) reach the underlying store.
import { Secret } from '@causedeck/config/env';
import { describe, expect, it, vi } from 'vitest';

import {
  createCorpusObjectStoreFromEnv,
  guardCorpusStore,
  isCorpusStoreKey,
} from '../corpus-store.ts';
import { corpusExportKey, corpusObjectKey, objectKey, type ObjectKey } from '../keys.ts';
import { createMemoryObjectStore } from '../memory-provider.ts';
import { StorageConfigError } from '../s3-provider.ts';

const SHA = 'a'.repeat(64);
const WORKSPACE = crypto.randomUUID();
const BODY = new Uint8Array([1, 2, 3]);

const workspaceKeys = (['document', 'audio', 'image', 'zip', 'export', 'quarantine'] as const).map(
  (kind) => objectKey({ workspaceId: WORKSPACE, kind, id: crypto.randomUUID() }),
);

const r2Env = {
  CORPUS_STORAGE_PROVIDER: 's3' as const,
  CORPUS_S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  CORPUS_S3_REGION: 'auto',
  CORPUS_S3_BUCKET: 'corpus',
  CORPUS_S3_ACCESS_KEY: new Secret('ck'),
  CORPUS_S3_SECRET_KEY: new Secret('cs'),
};

describe('createCorpusObjectStoreFromEnv', () => {
  it('returns the main store unchanged for CORPUS_STORAGE_PROVIDER=same', () => {
    const main = createMemoryObjectStore();

    expect(createCorpusObjectStoreFromEnv({ CORPUS_STORAGE_PROVIDER: 'same' }, main)).toBe(main);
  });

  it('builds a separate store for an R2 endpoint and a non-India region', () => {
    const main = createMemoryObjectStore();

    expect(createCorpusObjectStoreFromEnv(r2Env, main)).not.toBe(main);
  });

  it('rejects an empty bucket', () => {
    expect(() =>
      createCorpusObjectStoreFromEnv({ ...r2Env, CORPUS_S3_BUCKET: '' }, createMemoryObjectStore()),
    ).toThrow(StorageConfigError);
  });
});

describe('corpus store guard', () => {
  it('passes corpus originals and snapshot parts through', async () => {
    const inner = createMemoryObjectStore();
    const store = guardCorpusStore(inner);
    const pdf = corpusObjectKey(SHA);
    const part = corpusExportKey('snap-1', 'segments-0001');

    await store.put({ key: pdf, body: BODY, contentType: 'application/pdf' });
    await store.put({ key: part, body: BODY, contentType: 'application/x-ndjson' });

    expect((await store.get(pdf)).body).toEqual(BODY);
    expect((await inner.get(part)).body).toEqual(BODY);
    expect(await store.head(pdf)).not.toBeNull();
    await expect(store.presignGet(pdf)).resolves.toHaveProperty('url');
  });

  it.each(workspaceKeys)('never writes or reads workspace key %s', async (key) => {
    const inner = createMemoryObjectStore();
    const spies = [
      vi.spyOn(inner, 'put'),
      vi.spyOn(inner, 'putStream'),
      vi.spyOn(inner, 'get'),
      vi.spyOn(inner, 'getStream'),
      vi.spyOn(inner, 'head'),
      vi.spyOn(inner, 'delete'),
      vi.spyOn(inner, 'presignPut'),
      vi.spyOn(inner, 'presignGet'),
    ];
    const store = guardCorpusStore(inner);

    const calls: (() => Promise<unknown>)[] = [
      () => store.put({ key, body: BODY, contentType: 'application/pdf' }),
      () =>
        store.putStream({ key, body: (async function* () {})(), contentType: 'application/zip' }),
      () => store.get(key),
      () => store.getStream(key),
      () => store.head(key),
      () => store.delete(key),
      () => store.presignPut({ key, contentType: 'application/pdf', contentLength: 3 }),
      () => store.presignGet(key),
    ];
    for (const call of calls) {
      await expect(Promise.resolve().then(() => call())).rejects.toBeInstanceOf(StorageConfigError);
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await inner.head(key)).toBeNull();
  });

  it('refuses to list by workspace', async () => {
    await expect(
      guardCorpusStore(createMemoryObjectStore()).list(WORKSPACE),
    ).rejects.toBeInstanceOf(StorageConfigError);
  });

  it('recognises only corpus keys (negative examples)', () => {
    expect(isCorpusStoreKey(corpusObjectKey(SHA))).toBe(true);
    expect(isCorpusStoreKey(corpusExportKey('snap-1', 'p1'))).toBe(true);
    for (const raw of [
      'status/status.json',
      `corpus/${SHA}.txt`,
      'corpus/abc.pdf',
      '../corpus/x.pdf',
      'corpus-export/../ws/x.ndjson',
      'corpus-export/snap/part.pdf',
      `ws/${WORKSPACE}/document/2026/${crypto.randomUUID()}`,
    ]) {
      expect(isCorpusStoreKey(raw as ObjectKey)).toBe(false);
    }
  });
});
