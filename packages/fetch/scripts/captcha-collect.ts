// Usage: pnpm --filter @causedeck/fetch captcha:collect -- [--out <dir>] [--count <n>] [--cap <n>]
//        [--interval-ms <ms>] [--page <url>]
// Collects eCourts captcha IMAGES for the labelled accuracy set (#492, D-053). It only loads the
// public search page once to read the captcha image path and then requests that image endpoint:
// it never solves, never submits a form and never reads case content. Politeness is a D-053 hard
// line: one request per host per `--interval-ms` (never below 2000), a hard cap on total requests
// (`--cap`), and it stops at once when `KILL_CAPTCHA_BULK` or the host's own switch is set.
// Images are saved as `<prefix>-NNNN.png` (de-duplicated by content hash); labels are added later
// as sibling `<stem>.txt` files (see fixtures/ecourts-captchas/README.txt).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { hostKillSwitchName, KILL_CAPTCHA_BULK } from '../src/captcha/gate.ts';

const MIN_INTERVAL_MS = 2000;
const HARD_CAP_MAX = 2000;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const out = path.resolve(
  flag('--out') ?? path.join(import.meta.dirname, '../fixtures/ecourts-captchas'),
);
const page = flag('--page') ?? 'https://services.ecourts.gov.in/ecourtindia_v6/';
const want = Number(flag('--count') ?? '600');
const cap = Math.min(Number(flag('--cap') ?? String(Math.ceil(want * 1.2))), HARD_CAP_MAX);
const interval = Math.max(
  Number(flag('--interval-ms') ?? String(MIN_INTERVAL_MS)),
  MIN_INTERVAL_MS,
);

const host = new URL(page).host;
// A script reads the operator's kill switches straight from the environment (the library never does).
/* eslint-disable no-process-env */
const killed = (): boolean =>
  ['1', 'true'].includes(process.env[KILL_CAPTCHA_BULK] ?? '') ||
  ['1', 'true'].includes(process.env[hostKillSwitchName(host)] ?? '');
/* eslint-enable no-process-env */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let requests = 0;
let lastRequestAt = 0;
let cookie = '';

async function polite(url: string, keepSession = false): Promise<Response> {
  // A dropped socket is retried with exponential backoff (2s, 4s, ... up to 5 tries); every attempt
  // still waits the full interval and counts against the cap.
  for (let attempt = 0; ; attempt += 1) {
    const wait = lastRequestAt + interval - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    requests += 1;
    try {
      const res = await fetch(url, {
        // No cookie is replayed for images: every captcha comes from a fresh server session.
        headers: {
          'user-agent': 'CauseDeckCaptchaSample/1.0 (+accuracy measurement)',
          ...(keepSession ? { cookie } : {}),
        },
        signal: AbortSignal.timeout(20_000),
      });
      const set = res.headers.getSetCookie().map((c) => c.split(';')[0] ?? '');
      if (set.length > 0) cookie = set.join('; ');
      return res;
    } catch (error) {
      if (attempt >= 4 || requests >= cap) throw error;
      console.error(`Network error (${String(error)}); backing off.`);
      await sleep(interval * 2 ** attempt);
    }
  }
}

if (killed()) {
  console.error('Kill switch is set; not collecting.');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const seen = new Set<string>();
let n = 0;
for (const file of readdirSync(out)) {
  if (file.endsWith('.png')) n = Math.max(n, Number(/-(\d+)\.png$/.exec(file)?.[1] ?? 0));
}

const html = await (await polite(page, true)).text();
const src = /<img[^>]*id="captcha_image"[^>]*src="([^"?]+)\?[^"]*"/i.exec(html)?.[1];
if (src === undefined) {
  console.error('No captcha image on the page; nothing collected.');
  process.exit(1);
}
const endpoint = new URL(src, page).href;

let saved = 0;
while (saved < want && requests < cap) {
  if (killed()) {
    console.error('Kill switch set; stopping.');
    break;
  }
  const res = await polite(`${endpoint}?${String(Date.now())}${String(requests)}`);
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/png')) {
    console.error(`Stopping on HTTP ${String(res.status)} (a block or an error ends the run).`);
    break;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (seen.has(hash)) continue;
  seen.add(hash);
  n += 1;
  const name = `ec-${String(n).padStart(4, '0')}.png`;
  if (!existsSync(path.join(out, name))) writeFileSync(path.join(out, name), bytes);
  saved += 1;
}
console.log(JSON.stringify({ out, host, saved, requests, cap }));
