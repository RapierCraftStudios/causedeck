// `/api/judgments/[id]/pdf` (#1191, #1275): the download is presigned from the corpus store (the
// main store unless `CORPUS_STORAGE_PROVIDER=s3`), never the tenant object store, and only for a
// corpus original key.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  session: null as { user: { id: string } } | null,
  key: null as string | null,
  corpusPresign: vi.fn(),
  tenantPresign: vi.fn(),
}));

vi.mock('../../../../../../lib/auth.ts', () => ({
  getSession: () => Promise.resolve(state.session),
}));
vi.mock('../../../../../../lib/storage.ts', () => ({
  corpusStore: () => ({ presignGet: state.corpusPresign }),
  objectStore: () => ({ presignGet: state.tenantPresign }),
}));
vi.mock('@causedeck/core', () => ({ getJudgmentPdfKey: () => Promise.resolve(state.key) }));

const { GET } = await import('../route.ts');

const ID = '00000000-0000-4000-8000-00000000a001';
const SHA = 'b'.repeat(64);

const call = (id = ID) =>
  GET(new Request(`https://app.causedeck.test/api/judgments/${id}/pdf`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  state.session = { user: { id: 'u' } };
  state.key = `corpus/${SHA}.pdf`;
  state.corpusPresign.mockReset().mockResolvedValue({ url: 'https://corpus.example/signed' });
  state.tenantPresign.mockReset();
});

describe('GET /api/judgments/[id]/pdf', () => {
  it('redirects to a presigned URL from the corpus store, not the tenant store', async () => {
    const res = await call();

    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://corpus.example/signed');
    expect(state.corpusPresign).toHaveBeenCalledWith(`corpus/${SHA}.pdf`, expect.any(Object));
    expect(state.tenantPresign).not.toHaveBeenCalled();
  });

  it('is 401 signed out, 400 for a bad id and 404 for a non-corpus or missing key', async () => {
    state.session = null;
    expect((await call()).status).toBe(401);
    state.session = { user: { id: 'u' } };
    expect((await call('nope')).status).toBe(400);
    state.key = `ws/${'0'.repeat(8)}-0000-4000-8000-000000000001/document/2026/x`;
    expect((await call()).status).toBe(404);
    state.key = null;
    expect((await call()).status).toBe(404);
    expect(state.corpusPresign).not.toHaveBeenCalled();
  });
});
