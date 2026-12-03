// `/api/judgments/[id]/pdf` (#1274): a stored or cached original redirects to a presigned GET, a
// freshly fetched one streams, a refused one is 404 and an unreadable source goes back to the reader
// with `pdf=unavailable` (never an error page).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  session: { userId: 'u1' } as unknown,
  open: vi.fn(),
  presign: vi.fn(),
}));

vi.mock('../lib/auth.ts', () => ({ getSession: () => Promise.resolve(state.session) }));
vi.mock('../lib/storage.ts', () => ({ objectStore: () => ({ presignGet: state.presign }) }));
vi.mock('@causedeck/core', () => ({ openJudgmentPdf: state.open }));

import { GET } from '../app/api/judgments/[id]/pdf/route.ts';

const ID = '8f14e45f-ceea-4e67-9d4b-0a3b4c5d6e7f';
const SHA = 'a'.repeat(64);
const BACK = `/w/demo/research/judgments/${ID}`;
const call = (query = '') =>
  GET(new Request(`http://localhost/api/judgments/${ID}/pdf${query}`), {
    params: Promise.resolve({ id: ID }),
  });

beforeEach(() => {
  state.session = { userId: 'u1' };
  state.open.mockReset();
  state.presign.mockReset().mockResolvedValue({ url: 'https://store.example/signed' });
});

describe('GET /api/judgments/[id]/pdf', () => {
  it('redirects a stored or cached original to a presigned URL', async () => {
    state.open.mockResolvedValue({ kind: 'stored', key: `corpus/${SHA}.pdf` });
    const res = await call();
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://store.example/signed');
  });

  it('streams a freshly fetched original as an attachment', async () => {
    state.open.mockResolvedValue({ kind: 'bytes', body: new Uint8Array([37, 80, 68, 70]) });
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toContain('attachment');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });

  it('is 404 for a judgment that may not be served, 401 signed out and 400 for a bad id', async () => {
    state.open.mockResolvedValue({ kind: 'absent' });
    expect((await call()).status).toBe(404);
    state.session = null;
    expect((await call()).status).toBe(401);
    state.session = { userId: 'u1' };
    const bad = await GET(new Request('http://localhost/x'), {
      params: Promise.resolve({ id: 'nope' }),
    });
    expect(bad.status).toBe(400);
  });

  it('sends an unreadable source back to the reader with pdf=unavailable, not an error page', async () => {
    state.open.mockResolvedValue({ kind: 'unavailable' });
    const res = await call(`?back=${encodeURIComponent(BACK)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${BACK}?pdf=unavailable`);
  });

  it('never redirects off-site: an unsafe back target answers 503 JSON', async () => {
    state.open.mockResolvedValue({ kind: 'unavailable' });
    for (const back of ['https://evil.example/', '//evil.example/x', '/w/demo/../../x', '']) {
      const res = await call(`?back=${encodeURIComponent(back)}`);
      expect(res.status).toBe(503);
      expect(res.headers.get('Location')).toBeNull();
    }
  });
});
