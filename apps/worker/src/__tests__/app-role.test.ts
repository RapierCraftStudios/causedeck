// #1161: the long-running worker connects as the app role. The `pgboss` schema and queues are
// installed beforehand as the owner (the `migrate` service); the worker never runs DDL.
import { randomUUID } from 'node:crypto';

import { defineJob } from '@causedeck/core/jobs';
import { testAppDb, testDatabaseUrls } from '@causedeck/db/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createWorker } from '../worker.ts';

import {
  captureLogger,
  FAST_BOSS,
  installQueues,
  stopTestWorkers,
  uniqueName,
  waitFor,
} from './helpers.ts';

afterEach(async () => {
  await stopTestWorkers();
});

describe('worker as the app role', () => {
  it('worker runs as the app role with migrate:false after owner install', async () => {
    const done: string[] = [];
    const def = defineJob({
      name: uniqueName('approle'),
      schema: z.object({ workspaceId: z.uuid() }),
      retry: { limit: 1, delaySec: 1 },
      handler: (ctx) => {
        done.push(ctx.jobId);
        return Promise.resolve();
      },
    });
    await installQueues([def]);

    const worker = createWorker({
      connectionString: testDatabaseUrls().app,
      db: testAppDb(),
      logger: captureLogger().logger,
      registry: { definitions: [def] },
      pollingIntervalSeconds: 0.5,
      boss: FAST_BOSS,
    });
    // Record every statement pg-boss sends: a worker that runs DDL (create_queue, schema migration)
    // would fail on a locked-down role in production even when the objects already exist.
    const statements: string[] = [];
    const pgbossDb = worker.boss.getDb();
    const executeSql = pgbossDb.executeSql.bind(pgbossDb);
    pgbossDb.executeSql = (text, values) => {
      statements.push(text);
      return executeSql(text, values);
    };
    try {
      await worker.start();
      expect(worker.isReady()).toBe(true);
      expect(
        // pg-boss's own internal `__pgboss__*` queues are installed by the owner; asking again is a no-op.
        statements
          .filter((t) => !t.includes("create_queue('__pgboss__"))
          .filter((t) =>
            /create_queue|\b(create|alter|drop)\s+(table|schema|type|function|index)\b/i.test(t),
          ),
      ).toEqual([]);
      const id = await worker.boss.send(def.name, { workspaceId: randomUUID() });
      await waitFor(() => done.includes(id ?? ''));
    } finally {
      await worker.boss.stop({ graceful: false, timeout: 1000 }).catch(() => undefined);
    }
  });

  it('the app role is subject to RLS and cannot create objects in pgboss', async () => {
    const worker = createWorker({
      connectionString: testDatabaseUrls().app,
      db: undefined as never,
      logger: captureLogger().logger,
      registry: { definitions: [] },
    });
    try {
      await worker.start();
      const executeSql = (text: string) => worker.boss.getDb().executeSql(text);
      const { rows } = await executeSql(
        'select current_user as u, rolbypassrls as bypass from pg_roles where rolname = current_user',
      );
      expect(rows).toEqual([{ u: 'causedeck_app', bypass: false }]);
      await expect(executeSql('create table pgboss.should_fail (id int)')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await worker.boss.stop({ graceful: false, timeout: 1000 }).catch(() => undefined);
    }
  });
});
