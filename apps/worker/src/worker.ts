// The pg-boss worker (spike §1, §3.2). It runs as the app role (#1161): pg-boss starts with
// `migrate: false` and never issues DDL. The `pgboss` schema and one queue plus one `<name>__dlq`
// per registered job are installed beforehand by `scripts/install-pgboss.ts` as the owner (the
// `migrate` service). Every handler runs through `runJob`. Producers enqueue as the app role too.
import {
  deadLetterQueue,
  PGBOSS_SCHEMA,
  runJob,
  type AnyJobDefinition,
  type JobOutcome,
} from '@causedeck/core/jobs';
import { getWorkspaceFairnessConcurrency } from '@causedeck/core/usage';
import type { Database } from '@causedeck/db';
import type { Logger } from '@causedeck/observability';
import { PgBoss, type ConstructorOptions, type Job, type JobResult } from 'pg-boss';
import { GroupGate, fairnessGroupOf } from './fairness';

/** `boss.stop()` waits this long for in-flight jobs before failing them back to the queue. */
export const SHUTDOWN_TIMEOUT_MS = 30_000;
/** After the drain, open connections get this long (seconds) before the pool is closed hard. */
export const DB_CLOSE_TIMEOUT_SEC = 5;
/** Dead-lettered jobs are kept for 60 days so `jobs:dlq purge --older-than 30d` has work to do. */
export const DLQ_RETENTION_SECONDS = 60 * 24 * 60 * 60;

export interface JobRegistryLike {
  readonly definitions: readonly AnyJobDefinition[];
}

export interface CreateWorkerOptions {
  /** App-role connection string (`DATABASE_URL`), already `pg`-compatible (see `pgConnectionString`). */
  readonly connectionString: string;
  /** App-role client handlers run against (`DATABASE_URL`). */
  readonly db: Database;
  readonly logger: Logger;
  readonly registry: JobRegistryLike;
  /** Poll interval in seconds. pg-boss default 2; tests use 0.5. */
  readonly pollingIntervalSeconds?: number;
  /** Extra pg-boss constructor options (tests shorten intervals). */
  readonly boss?: Partial<ConstructorOptions>;
}

export interface Worker {
  readonly boss: PgBoss;
  start(): Promise<void>;
  /** Graceful stop: in-flight jobs get `timeoutMs` to finish, then are failed and retried later. */
  stop(timeoutMs?: number): Promise<void>;
  /** pg-boss is started and every registered handler is subscribed. */
  isReady(): boolean;
  /** Round trip to Postgres through pg-boss's pool. */
  ping(): Promise<void>;
}

/**
 * The per-call gate limit for a workspace-grouped job: its plan's default (#221). Explicit
 * `fairnessKey` groups and system jobs keep the definition's cap (undefined). A failed lookup falls
 * back to that cap too.
 */
async function workspaceGroupLimit(
  db: Database,
  logger: Logger,
  def: AnyJobDefinition,
  data: unknown,
  group: string | undefined,
): Promise<number | undefined> {
  const workspaceId =
    data !== null && typeof data === 'object'
      ? (data as { workspaceId?: unknown }).workspaceId
      : null;
  if (group === undefined || typeof workspaceId !== 'string' || group !== workspaceId) {
    return undefined;
  }
  try {
    return await getWorkspaceFairnessConcurrency(db, workspaceId);
  } catch (err) {
    logger.warn({ err, job: def.name }, 'fairness plan lookup failed; using the job default');
    return undefined;
  }
}

function toResult(id: string, outcome: JobOutcome): JobResult {
  return outcome.status === 'completed'
    ? { id, status: 'completed' }
    : { id, status: outcome.status, output: { error: outcome.error } };
}

/** Create or sync one job's queue and DLQ. DDL: run as the schema owner (`scripts/install-pgboss.ts`). */
export async function ensureQueue(boss: PgBoss, def: AnyJobDefinition): Promise<void> {
  const dlq = deadLetterQueue(def.name);
  await boss.createQueue(dlq, { retentionSeconds: DLQ_RETENTION_SECONDS, retryLimit: 0 });
  const retry = {
    retryLimit: def.retry.limit,
    retryDelay: def.retry.delaySec,
    retryBackoff: def.retry.backoff,
    retryDelayMax: def.retry.delayMaxSec,
    expireInSeconds: def.timeoutSec,
  };
  await boss.createQueue(def.name, {
    ...retry,
    policy: def.singleton?.policy ?? 'standard',
    deadLetter: dlq,
  });
  // createQueue leaves an existing queue alone; keep its retry policy in step with the definition.
  await boss.updateQueue(def.name, {
    retryLimit: retry.retryLimit,
    retryDelay: retry.retryDelay,
    retryBackoff: retry.retryBackoff,
    expireInSeconds: retry.expireInSeconds,
  });
}

export function createWorker(options: CreateWorkerOptions): Worker {
  const { db, logger, registry } = options;
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: PGBOSS_SCHEMA,
    application_name: 'causedeck-worker',
    migrate: false,
    ...options.boss,
  });
  boss.on('error', (err) => {
    logger.error({ err }, 'pg-boss error');
  });
  let ready = false;

  return {
    boss,
    async start() {
      await boss.start();
      for (const def of registry.definitions) {
        // Exact per-process fairness cap; pg-boss groupConcurrency alone races across fetch loops.
        const gate = new GroupGate(def.fairnessConcurrency);
        await boss.work(
          def.name,
          {
            localConcurrency: def.concurrency,
            groupConcurrency: def.fairnessConcurrency,
            batchSize: 1,
            perJobResults: true,
            pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2,
          },
          async (jobs: Job<unknown>[]) => {
            const results: JobResult[] = [];
            for (const job of jobs) {
              const run = () => runJob(def, job, { db, logger });
              const group = fairnessGroupOf(job.data);
              const limit = await workspaceGroupLimit(db, logger, def, job.data, group);
              const outcome = await gate.run(group, run, limit);
              results.push(toResult(job.id, outcome));
            }
            return results;
          },
        );
      }
      ready = true;
      logger.info({ queues: registry.definitions.map((d) => d.name) }, 'worker started');
    },
    async stop(timeoutMs = SHUTDOWN_TIMEOUT_MS) {
      ready = false;
      await boss.stop({ graceful: true, timeout: timeoutMs });
    },
    isReady: () => ready,
    async ping() {
      await boss.getDb().executeSql('select 1');
    },
  };
}

export interface ShutdownHooks {
  readonly logger: Logger;
  /** Defaults to `process.exit`. */
  readonly exit?: (code: number) => void;
  readonly signals?: readonly NodeJS.Signals[];
}

/**
 * On SIGTERM/SIGINT run `shutdown` once (e.g. `worker.stop()` then close pools) and exit 0, or 1 if
 * it throws. A second signal while stopping is ignored, so the 30 s drain is not cut short.
 */
export function handleShutdownSignals(shutdown: () => Promise<void>, hooks: ShutdownHooks): void {
  const exit = hooks.exit ?? ((code: number) => process.exit(code));
  let stopping = false;
  for (const signal of hooks.signals ?? (['SIGTERM', 'SIGINT'] as const)) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      hooks.logger.info({ signal }, 'worker stopping');
      shutdown().then(
        () => {
          hooks.logger.info('worker stopped');
          exit(0);
        },
        (err: unknown) => {
          hooks.logger.error({ err }, 'worker shutdown failed');
          exit(1);
        },
      );
    });
  }
}
