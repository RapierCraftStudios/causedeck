import { JobFailedError, type ScrapeResponse } from 'alterlab';
import { describe, expect, it } from 'vitest';

import { createFetcher } from '../fetcher.ts';
import {
  AlterlabCallError,
  createAlterlabProvider,
  sanitizeSdkError,
  type AlterlabClient,
} from '../providers/alterlab.ts';
import type { ProviderRequest } from '../types.ts';

const REQUEST: ProviderRequest = {
  url: 'https://nclt.gov.in/list',
  maxTier: 'headless',
  maxCostDollars: 0.05,
  proxyCountry: 'IN',
  failFast: true,
};

/** Shape of a live 2026-12-01 response: top-level `tier_used`/`credits_used` are not populated. */
const LIVE = {
  url: REQUEST.url,
  status_code: 200,
  content: '<html>cause list</html>',
  html: '<html>cause list</html>',
  headers: { 'content-type': 'text/html; charset=utf-8' },
  cached: false,
  response_time_ms: 900,
  size_bytes: 24,
  cost_usd: '0.002500',
  billing: {
    total_credits: 2500,
    final_cost_microcents: 2500,
    tier_used: '2',
    byop_applied: false,
    byos_applied: false,
  },
} as unknown as ScrapeResponse;

const clientReturning = (
  response: unknown,
  extra: Partial<AlterlabClient> = {},
): AlterlabClient => ({
  scrape: () => Promise.resolve(response as ScrapeResponse),
  ...extra,
});

describe('AlterLab provider: live response shape', () => {
  it('reads tier and cost from billing / cost_usd', async () => {
    const out = await createAlterlabProvider(clientReturning(LIVE)).fetch(REQUEST);
    expect(out).toMatchObject({ status: 200, tierUsed: 'headless', costDollars: 0.0025 });
    expect(out.body).toContain('cause list');
  });

  it('falls back to billing credits (1 credit = $0.000001) when cost_usd is absent', async () => {
    const rest: Record<string, unknown> = { ...LIVE };
    delete rest['cost_usd'];
    const out = await createAlterlabProvider(clientReturning(rest)).fetch(REQUEST);
    expect(out.costDollars).toBeCloseTo(0.0025, 10);
    expect(Number.isNaN(out.costDollars)).toBe(false);
  });

  it('passes max_credits in documented credit units', async () => {
    let seen: unknown;
    const client: AlterlabClient = {
      scrape: (r) => ((seen = r), Promise.resolve(LIVE)),
    };
    await createAlterlabProvider(client).fetch(REQUEST);
    expect(seen).toMatchObject({ cost_controls: { max_credits: 50_000, max_tier: '2' } });
  });
});

describe('AlterLab provider: sync_downgraded and failures', () => {
  const downgraded = { job_id: 'job-1', sync_downgraded: true, status: 'pending' };

  it('collects the result of a sync_downgraded 202 through waitForJob', async () => {
    const client = clientReturning(downgraded, {
      waitForJob: () => Promise.resolve({ job_id: 'job-1', status: 'completed', result: LIVE }),
    });
    const out = await createAlterlabProvider(client).fetch(REQUEST);
    expect(out).toMatchObject({ status: 200, tierUsed: 'headless' });
  });

  it('fails with a sanitized error when the downgraded job has no result', async () => {
    const client = clientReturning(downgraded, {
      waitForJob: () => Promise.resolve({ job_id: 'job-1', status: 'failed' }),
    });
    await expect(createAlterlabProvider(client).fetch(REQUEST)).rejects.toBeInstanceOf(
      AlterlabCallError,
    );
  });

  it('turns a JobFailedError into a sanitized error', async () => {
    const failed = new JobFailedError('job-2', 'failed', 'boom');
    const client = clientReturning(downgraded, { waitForJob: () => Promise.reject(failed) });
    const error = await createAlterlabProvider(client)
      .fetch(REQUEST)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AlterlabCallError);
    expect(error).toMatchObject({ code: 'job_failed' });
  });
});

describe('SDK error sanitizing', () => {
  const KEY = 'al_live_SECRET_KEY_123';
  const axiosLike = Object.assign(new Error('Request failed with status code 422'), {
    code: 'ERR_BAD_REQUEST',
    config: { headers: { 'X-API-Key': KEY } },
    request: { _header: `X-API-Key: ${KEY}` },
    response: { status: 422, data: { detail: 'bad url' }, config: { headers: { k: KEY } } },
  });

  it('keeps status, code and body only', () => {
    const safe = sanitizeSdkError(axiosLike);
    expect(safe).toMatchObject({ status: 422, code: 'ERR_BAD_REQUEST' });
    expect(safe.body).toContain('bad url');
    expect(JSON.stringify(safe)).not.toContain(KEY);
    expect(Object.keys(safe)).not.toContain('config');
  });

  it('the fetcher never attaches the raw SDK error (or its config) as the cause', async () => {
    const fetcher = createFetcher({
      registry: {
        policyFor: () =>
          Promise.resolve({
            sourceId: 'in.nclt.bengaluru',
            kind: 'court',
            baseUrl: 'https://nclt.gov.in',
            rateLimitPerMinute: 5,
            maxTier: 'proxy',
            maxCostDollars: 0.02,
            captchaBulkCleared: false,
            version: '2026-10-23T00:00:00.000Z',
          }),
      },
      alterlab: { fetch: () => Promise.reject(axiosLike) },
      clock: { now: () => new Date(0) },
      usage: { record: () => Promise.resolve() },
      log: { record: () => Promise.resolve() },
    });
    const error = await fetcher
      .fetchSource('in.nclt.bengaluru', 'https://nclt.gov.in/cause-list')
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: 'provider_failed' });
    expect((error as Error).cause).toBeInstanceOf(AlterlabCallError);
    expect(JSON.stringify((error as Error).cause)).not.toContain(KEY);
    expect((error as Error).cause).not.toHaveProperty('config');
  });
});
