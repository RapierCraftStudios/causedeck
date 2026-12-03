// `/api/judgments/[id]/pdf` (#1191, #1274): "Download PDF" in the in-app judgment reader. The original
// PDF of a public judgment, never the stored provenance URL. `GET` needs a signed-in session (the
// reader is a workspace page; the corpus is the same for every workspace), then core `openJudgmentPdf`
// applies the reader's rules (redacted, title not masked, not sensitive: the original carries the
// unmasked names, D-053). A stored original, or an Open Data one already in the bounded cache, is a
// redirect to a 60-second presigned GET with `attachment` and `application/pdf`. An Open Data original
// not yet cached is fetched from the dataset bucket, sha256-verified, cached and streamed. When that
// source cannot be read the answer is a redirect back to the reader (`?back=`, a `/w/` path) with
// `pdf=unavailable`, which shows a "source unavailable" notice instead of an error page.
// 401 signed out, 400 bad id, 404 no stored or servable PDF.
import { openJudgmentPdf } from '@causedeck/core';
import {
  DOWNLOAD_URL_TTL_SECONDS,
  attachmentDisposition,
  isCorpusObjectKey,
  type ObjectKey,
} from '@causedeck/storage';
import { z } from 'zod';

import { getSession } from '../../../../../lib/auth.ts';
import { objectStore } from '../../../../../lib/storage.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const idSchema = z.uuid();

/** The reader page to return to: a same-origin `/w/` path, never an absolute or protocol-relative URL. */
const BACK = /^\/w\/[A-Za-z0-9_-]+\/research\/judgments\/[0-9a-f-]{36}$/;

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const session = await getSession();
  if (!session) return json(401, { error: 'unauthorized' });
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return json(400, { error: 'invalid' });

  const opened = await openJudgmentPdf(id.data);
  if (opened.kind === 'absent') return json(404, { error: 'not_found' });
  if (opened.kind === 'unavailable') {
    const back = new URL(request.url).searchParams.get('back') ?? '';
    if (!BACK.test(back)) return json(503, { error: 'source_unavailable' });
    return new Response(null, {
      status: 302,
      headers: { Location: `${back}?pdf=unavailable`, 'Cache-Control': 'no-store' },
    });
  }
  if (opened.kind === 'bytes') {
    return new Response(opened.body as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': attachmentDisposition(`${id.data}.pdf`),
        'Cache-Control': 'no-store',
      },
    });
  }
  // Only corpus originals (`corpus/<sha256>.pdf`): never a workspace object.
  if (!isCorpusObjectKey(opened.key)) return json(404, { error: 'not_found' });

  const signed = await objectStore().presignGet(opened.key as ObjectKey, {
    expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
    contentDisposition: attachmentDisposition(`${id.data}.pdf`),
    contentType: 'application/pdf',
  });
  return new Response(null, {
    status: 302,
    headers: { Location: signed.url, 'Cache-Control': 'no-store' },
  });
}
