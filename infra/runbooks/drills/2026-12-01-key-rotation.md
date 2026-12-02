# Drill record: key rotation (technical), staging copy, 2026-12-01

```
Date: 2026-12-01
Runbook: key-rotation
Type: technical, on scratch copies only. The live staging keys were not changed.
Scenario: (1) KEK rotation with DEK re-wrap on the restored copy of the staging database;
  (2) backup encryption key rotation on a small scratch Postgres and a scratch MinIO.
Participants: operator agent (no human participant)
Facilitator: operator agent
Timeline (UTC): KEK rotation about 08:06 on ops-restore-drill; backup key rotation 08:12 to 08:13 on
  ops-keyrot-pg and ops-rot-minio (all removed afterwards).
Measurements:
  1. KEK rotation (step 1 of the runbook; the same functions as rotate-kek.ts: pendingRewrap, rewrapAll,
     run in the worker image because the script needs pnpm and the monorepo):
       dry run: pending 3; rotate: rewrapped 3, remaining 0, 237 ms; dry run: pending 0;
       re-run with only the new KEK configured: rewrapped 0, remaining 0.
     The new KEK was random and discarded; the old KEK is the staging KEK, read from the environment
     and never printed.
  5. Backup encryption key (step 5): with a scratch 200,000-row database, base backup with old key,
     new key deployed, base backup with new key:
       backup-list shows both backups (no key needed);
       fetch of the new backup with the new key: PG_VERSION and data extracted;
       fetch of the old backup with the new key: rejected ("tar extract failed: corrupted chunk"),
         0 files extracted;
       fetch of the old backup with the old key: works (so the old key must be kept until the last
         backup made with it ages out, as the runbook says);
       `wal-g delete target` of the old backup, then only the new key is needed.
Findings:
  - The runbook's "known gap" for the KEK (provider names the env key kek-1) was not exercised; the
    drill used an explicit two-key provider as the script does.
  - Not drilled: session/JWT secrets, API keys, SSH and deploy keys, the emergency path (they touch the
    live stack or CI secrets). The tabletops are not covered here.
Runbook changes: none needed.
Signed off by: NOT SIGNED (human sign-off pending).
```
