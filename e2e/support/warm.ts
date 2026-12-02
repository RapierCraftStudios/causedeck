// Route warm-up for the per-worker `next start` servers (#995). The e2e build is already compiled,
// but a fresh server still pays for its first request to every route: lazy loading of the route's
// server chunks, the first database connections of the pool, the session lookup. Under two
// parallel workers on a shared runner that first hit took long enough to trip 30 s test timeouts,
// "Something went wrong" error boundaries and CONNECT_TIMEOUT on cold pages (about 15 flaky tests
// per shard). Warming every static workspace page once, before the first test, moves that cost out
// of the timed specs. It never weakens an assertion: tests still run against the same build.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { originFor } from './server-pool.ts';

/** Static pages under `/w/<slug>/` (no dynamic segments); see apps/web/app/(app)/w/[slug]. */
export const WARM_WORKSPACE_PATHS: readonly string[] = [
  'today',
  'tomorrow',
  'matters',
  'courts',
  'courts/rosters',
  'courts/rosters/import',
  'courts/insights',
  'briefs',
  'calendar',
  'inbox',
  'inbox/import/whatsapp',
  'people',
  'people/enquiries',
  'memory',
  'memory/playbooks',
  'memory/review',
  'memory/precedents',
  'drafts',
  'invoices',
  'invoices/new',
  'insights',
  'insights/report',
  'obligations',
  'limitation',
  'notices',
  'activity',
  'research',
  'updates',
  'news',
  'portfolio',
  'import',
  'help',
  'billing',
  'settings',
  'settings/profile',
  'settings/members',
  'settings/roles',
  'settings/notifications',
  'settings/audit',
  'settings/usage',
  'settings/privacy',
  'settings/export',
  'settings/danger',
  'settings/integrations',
  'settings/integrations/calendar',
  'settings/integrations/email',
  'settings/court-watch',
  'settings/case-watch',
  'settings/research',
  'settings/support',
  'settings/sso',
];

const CONCURRENCY = 4;
const PER_REQUEST_MS = 20_000;
/** One settle request: above the e2e connect timeout (server-pool.ts), so a hung connect fails first. */
const SETTLE_REQUEST_MS = 12_000;
const WARM_WORKSPACE = 'chennai-solo';
/** The owner session saved by global-setup.ts (same path as fixtures/auth.ts `storageStatePath`). */
const OWNER_STATE = path.join(
  fileURLToPath(new URL('../.auth', import.meta.url)),
  `${WARM_WORKSPACE}-owner.json`,
);

function cookieHeader(): string {
  const state = JSON.parse(readFileSync(OWNER_STATE, 'utf8')) as {
    cookies?: { name: string; value: string }[];
  };
  return (state.cookies ?? []).map((c) => `${c.name}=${c.value}`).join('; ');
}

/**
 * GET every warm path (and the public sign-in page) on the server at `port`, signed in as the
 * seeded owner of chennai-solo. Best effort: a failed or slow request is ignored (the tests are the
 * check) and the whole pass is bounded by `budgetMs`.
 */
export async function warmServer(port: number, budgetMs = 60_000): Promise<void> {
  const origin = originFor(port);
  let cookie = '';
  try {
    cookie = cookieHeader();
  } catch {
    // No saved session (a run without global setup): warm the public pages only.
  }
  const urls = [
    `${origin}/sign-in`,
    ...(cookie ? WARM_WORKSPACE_PATHS.map((p) => `${origin}/w/${WARM_WORKSPACE}/${p}`) : []),
  ];
  const deadline = Date.now() + budgetMs;
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < urls.length && Date.now() < deadline) {
      const url = urls[next++] as string;
      try {
        const response = await fetch(url, {
          headers: { cookie, origin },
          signal: AbortSignal.timeout(PER_REQUEST_MS),
        });
        await response.arrayBuffer();
      } catch {
        // Best effort.
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, run));
}

/**
 * Make the server's own database pools reconnect after a reset, before the test's first request
 * does (#1228). The reset kills the server's pooled sockets and re-clones the database; a reconnect
 * that then hangs waits out the connect timeout, which is the whole test budget. Each round hits
 * `/readyz` (app pool) and a signed-in page (session lookup on the auth pool); a failed round is
 * retried on fresh sockets. Throws when the server never answers within `budgetMs`.
 */
export async function settleServer(port: number, budgetMs = 45_000): Promise<void> {
  const origin = originFor(port);
  let cookie = '';
  try {
    cookie = cookieHeader();
  } catch {
    // No saved session: settle on the readiness probe only.
  }
  const urls = [`${origin}/readyz`, ...(cookie ? [`${origin}/w/${WARM_WORKSPACE}/help`] : [])];
  const deadline = Date.now() + budgetMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      for (const url of urls) {
        const response = await fetch(url, {
          headers: { cookie, origin },
          signal: AbortSignal.timeout(SETTLE_REQUEST_MS),
        });
        await response.arrayBuffer();
        if (response.status >= 500) throw new Error(`${url} answered ${String(response.status)}`);
      }
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(
    `e2e: server at ${origin} did not settle after a reset: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}
