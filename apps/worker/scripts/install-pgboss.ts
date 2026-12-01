// Installs (or upgrades) the `pgboss` schema and every registered queue as the schema owner, then
// exits. The `migrate` service runs it after the database migrations, so the long-running worker
// can connect as the app role and never run DDL (#1161). The e2e harness runs it too: its stack has
// no worker, but producers need the schema and the queues.
// Usage: DATABASE_URL_OWNER=... tsx scripts/install-pgboss.ts
import { registry } from '@causedeck/core/jobs';
import { PgBoss } from 'pg-boss';

import { pgConnectionString } from '../src/pg-url.ts';
import { ensureQueue } from '../src/worker.ts';

// eslint-disable-next-line no-process-env -- a one-shot script configured by its caller.
const connectionString = process.env.DATABASE_URL_OWNER;
if (!connectionString) throw new Error('DATABASE_URL_OWNER is required');

const boss = new PgBoss({
  connectionString: pgConnectionString(connectionString),
  schema: 'pgboss',
  application_name: 'causedeck-pgboss-install',
  supervise: false,
  schedule: false,
});
boss.on('error', (error) => {
  console.error(error);
});
await boss.start();
for (const def of registry.definitions) await ensureQueue(boss, def);
await boss.stop({ graceful: true, timeout: 5000 });
console.log(`pgboss: schema and ${String(registry.definitions.length)} queue(s) installed`);
