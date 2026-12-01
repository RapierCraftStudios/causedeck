// The AlterLab provider: the only module in the workspace that imports the `alterlab` SDK (2.5.9).
// The SDK has no dollar cap, so the cap goes in as `max_credits` and the cost comes back from the
// billing details in microcents; the fetcher re-checks both after the call.
import {
  AlterLab,
  type JobStatusResponse,
  type ScrapeRequest,
  type ScrapeResponse,
} from 'alterlab';

import { createMockProvider, type MockFixture } from './mock.ts';
import type { FetchProvider, FetchTier, ProviderRequest, ProviderResponse } from '../types.ts';

/** SDK tier names (`0.5` ... `4`) for each of our tiers. */
const SDK_TIER: Readonly<Record<FetchTier, string>> = {
  http: '1.5',
  headless: '2',
  proxy: '3',
  captcha: '4',
};

/** Documented SDK unit: 1 credit (the `billing` microcent figures) = $0.000001. */
const CREDITS_PER_DOLLAR = 1_000_000;

/** Credits per dollar used to turn `maxCostDollars` into the SDK's `max_credits`. */
export const DEFAULT_CREDITS_PER_DOLLAR = CREDITS_PER_DOLLAR;

const MAX_BODY_CHARS = 2000;

/** A provider failure reduced to `status`, `code` and the body: never the SDK's request config. */
export class AlterlabCallError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
    readonly body: string | null,
  ) {
    super(message);
    this.name = 'AlterlabCallError';
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/**
 * Reduces any thrown SDK error (axios errors carry the API key in `config`, `JobFailedError` has
 * a job status) to an `AlterlabCallError`. Safe to log; idempotent.
 */
export function sanitizeSdkError(error: unknown): AlterlabCallError {
  if (error instanceof AlterlabCallError) return error;
  const e = asRecord(error);
  const response = asRecord(e['response']);
  const data = response['data'];
  const status = typeof response['status'] === 'number' ? response['status'] : null;
  const code = typeof e['code'] === 'string' ? e['code'] : null;
  let body: string | null = null;
  if (data !== undefined && data !== null) {
    body = (typeof data === 'string' ? data : JSON.stringify(data)).slice(0, MAX_BODY_CHARS);
  } else if (typeof e['jobId'] === 'string') {
    body = JSON.stringify({ job_id: e['jobId'], status: e['status'] }).slice(0, MAX_BODY_CHARS);
  }
  const message = typeof e['message'] === 'string' ? e['message'] : 'AlterLab call failed';
  return new AlterlabCallError(message, status, code, body);
}

/** Anything above tier 3 may have solved a challenge, so it is reported as `captcha`. */
export function tierFromSdk(tier: string | undefined): FetchTier {
  const n = Number(tier);
  if (!Number.isFinite(n) || tier === undefined) return 'captcha';
  if (n <= 1.5) return 'http';
  if (n <= 2) return 'headless';
  if (n <= 3) return 'proxy';
  return 'captcha';
}

export interface AlterlabClient {
  scrape(request: ScrapeRequest): Promise<ScrapeResponse>;
  waitForJob?(jobId: string): Promise<JobStatusResponse>;
}

/** The raw 202 body of a `sync_downgraded` scrape, which older callers see typed as a response. */
function downgradedJobId(raw: unknown): string | undefined {
  const r = asRecord(raw);
  const jobId = r['job_id'];
  return typeof jobId === 'string' && r['status_code'] === undefined ? jobId : undefined;
}

async function scrapeToCompletion(
  client: AlterlabClient,
  request: ScrapeRequest,
): Promise<ScrapeResponse> {
  const raw = await client.scrape(request);
  const jobId = downgradedJobId(raw);
  if (jobId === undefined) return raw;
  if (client.waitForJob === undefined)
    throw new AlterlabCallError('sync_downgraded', 202, null, null);
  const job = await client.waitForJob(jobId);
  if (job.result === undefined) {
    throw new AlterlabCallError(
      `job ${jobId} ended ${job.status} without a result`,
      null,
      null,
      null,
    );
  }
  return job.result;
}

/** A sync_downgraded result can lack headers; default to HTML. */
const contentTypeOf = (response: ScrapeResponse): string => {
  const type = asRecord(response.headers)['content-type'];
  return typeof type === 'string' ? type : 'text/html';
};

/** Cost in dollars: `cost_usd`, else billing microcents / credits, else the top-level credits. */
export function costFromResponse(response: ScrapeResponse): number {
  const usd = Number(response.billing?.cost_usd ?? response.cost_usd);
  if ((response.billing?.cost_usd ?? response.cost_usd) !== undefined && Number.isFinite(usd)) {
    return usd;
  }
  const credits =
    response.billing?.final_cost_microcents ??
    response.billing?.total_credits ??
    response.credits_used;
  return Number.isFinite(credits) ? credits / CREDITS_PER_DOLLAR : 0;
}

export function createAlterlabProvider(
  client: AlterlabClient,
  { creditsPerDollar = DEFAULT_CREDITS_PER_DOLLAR }: { creditsPerDollar?: number } = {},
): FetchProvider {
  return {
    async fetch(request: ProviderRequest): Promise<ProviderResponse> {
      let response: ScrapeResponse;
      try {
        response = await scrapeToCompletion(client, {
          url: request.url,
          sync: true,
          proxy_country: request.proxyCountry,
          cost_controls: {
            max_tier: SDK_TIER[request.maxTier],
            max_credits: request.maxCostDollars * creditsPerDollar,
            fail_fast: request.failFast,
          },
        });
      } catch (error) {
        throw sanitizeSdkError(error);
      }
      const tierUsed = tierFromSdk(response.billing?.tier_used ?? response.tier_used);
      const costDollars = costFromResponse(response);
      const content = response.html ?? response.content;
      return {
        status: response.status_code,
        body: typeof content === 'string' ? content : JSON.stringify(content),
        contentType: contentTypeOf(response),
        tierUsed,
        costDollars,
      };
    },
  };
}

/** The AlterLab provider when a key is set, else the offline mock (never a half-configured one). */
export function createProvider({
  apiKey,
  fixtures,
}: {
  apiKey?: string | undefined;
  fixtures?: Readonly<Record<string, MockFixture>>;
}): FetchProvider {
  if (apiKey === undefined || apiKey === '') return createMockProvider(fixtures);
  return createAlterlabProvider(new AlterLab({ apiKey }));
}
