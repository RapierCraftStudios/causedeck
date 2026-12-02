// Supreme Court notices and circulars page (#610): a table whose title cell links the PDF and whose
// second cell repeats the link. The page prints no date column; the document URL carries the upload
// date (`/uploads/2026/11/2026111949.pdf`: year, month, then `YYYYMMDD` and a serial), which is the
// issue date, unless the title says "dated dd.mm.yyyy". A row with neither is skipped, never guessed.
import { normaliseDate } from '@causedeck/adapters';

import {
  absoluteUrl,
  buildNotice,
  type NoticeParseResult,
  type NoticeSourceConfig,
  type ParsedNotice,
} from './types.ts';

export const SC_NOTICES_SOURCE_ID = 'in.sc.notices';

/** The forum catalogue has no Supreme Court forum yet, so a notice names none and matches none. */
export const SC_NOTICE_CONFIG: Omit<NoticeSourceConfig, 'baseUrl'> = {
  defaultForumCodes: [],
  benchKeywords: {},
};

const ANCHOR = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/i;
const UPLOAD_DATE = /\/uploads\/(\d{4})\/(\d{2})\/(\d{4})(\d{2})(\d{2})\d*\.[a-z0-9]+(?:$|[?#])/i;
const TITLE_DATE = /\bdated\s*:?\s*(\d{1,2}[./-]\d{1,2}[./-]\d{4})/i;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** The date in the upload path, only when its folder year and month agree with the file stem. */
function uploadDate(url: string): string | null {
  const m = UPLOAD_DATE.exec(url);
  if (m === null || m[1] !== m[3] || m[2] !== m[4]) return null;
  return normaliseDate(`${m[5] ?? ''}/${m[4] ?? ''}/${m[3] ?? ''}`);
}

/** Parse the Supreme Court notices page; `baseUrl` resolves relative links. */
export function parseScNotices(html: string, baseUrl: string): NoticeParseResult {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const config = { ...SC_NOTICE_CONFIG, baseUrl };
  const notices: ParsedNotice[] = [];
  let skipped = 0;
  for (const row of clean.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const anchor = ANCHOR.exec(row[1] ?? '');
    if (anchor === null) continue;
    const title = decode((anchor[3] ?? '').replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    const url = absoluteUrl(decode(anchor[1] ?? anchor[2] ?? ''), baseUrl);
    const stated = TITLE_DATE.exec(title);
    const notice = buildNotice(
      {
        title,
        issuedOn: (stated && normaliseDate(stated[1] ?? '')) || (url && uploadDate(url)) || null,
        url,
      },
      config,
    );
    if (notice === null) skipped += 1;
    else notices.push(notice);
  }
  return { notices, skipped };
}
