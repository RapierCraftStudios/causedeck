// WAL-G key preflight, archive health check, timer units and key-format docs (#1207).
// `node --test infra/scripts/walg-preflight.test.mjs`. No Docker: runs the real scripts; only the
// psql client of the archive check is replaced by a program that prints canned pg_stat_archiver rows.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const infra = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(infra, rel), 'utf8');
const tmp = mkdtempSync(path.join(tmpdir(), 'walg-'));
const keyFile = (name, content) => {
  const f = path.join(tmp, name);
  writeFileSync(f, content);
  return f;
};

const HEX = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const preflight = (keyPath, transform, extra = {}) =>
  spawnSync('sh', [path.join(infra, 'docker/postgres/walg-preflight.sh')], {
    env: {
      PATH: process.env.PATH,
      WALG_LIBSODIUM_KEY_PATH: keyPath,
      WALG_LIBSODIUM_KEY_TRANSFORM: transform,
      ...extra,
    },
    encoding: 'utf8',
  });

describe('walg-preflight', () => {
  it('walg-preflight rejects a 32-byte raw key with transform hex', () => {
    // 32 bytes with printable and non-hex bytes, like the staging key that panicked wal-push.
    const raw = keyFile('raw.key', Buffer.from('>0123456789abcdef0123456789abcde'));
    assert.equal(Buffer.byteLength(readFileSync(raw)), 32);
    const r = preflight(raw, 'hex');
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(r.stderr, /transform hex/);
    assert.match(r.stderr, /64 hex characters/);
    assert.doesNotMatch(r.stderr, /0123456789abcde/);
  });

  it('accepts 64 hex characters with or without one trailing newline', () => {
    assert.equal(preflight(keyFile('h1.key', HEX), 'hex').status, 0);
    assert.equal(preflight(keyFile('h2.key', `${HEX}\n`), 'hex').status, 0);
    assert.equal(preflight(keyFile('h3.key', HEX.toUpperCase()), 'hex').status, 0);
  });

  it('rejects wrong-length, non-hex and double-newline hex keys', () => {
    for (const [n, c] of [
      ['s.key', HEX.slice(0, 63)],
      ['l.key', `${HEX}0`],
      ['x.key', `${HEX.slice(0, 63)}g`],
      ['n.key', `${HEX}\n\n`],
    ]) {
      const r = preflight(keyFile(n, c), 'hex');
      assert.equal(r.status, 1, n);
      assert.doesNotMatch(r.stderr, new RegExp(HEX.slice(0, 20)), n);
    }
  });

  it('base64 must decode to 32 bytes; none must be 32 bytes', () => {
    const b64 = Buffer.alloc(32, 7).toString('base64');
    assert.equal(preflight(keyFile('b.key', `${b64}\n`), 'base64').status, 0);
    assert.equal(
      preflight(keyFile('b2.key', Buffer.alloc(31, 7).toString('base64')), 'base64').status,
      1,
    );
    assert.equal(preflight(keyFile('n32.key', Buffer.alloc(32, 9)), 'none').status, 0);
    assert.equal(preflight(keyFile('n31.key', Buffer.alloc(31, 9)), 'none').status, 1);
    assert.equal(preflight(keyFile('u.key', HEX), 'rot13').status, 1);
  });

  it('an empty or /dev/null key refuses, unless WALG_DISABLED=1 (exit 10, loud log)', () => {
    for (const k of ['/dev/null', keyFile('empty.key', ''), path.join(tmp, 'missing.key')]) {
      const r = preflight(k, 'hex');
      assert.equal(r.status, 1, k);
      assert.match(r.stderr, /WALG_DISABLED=1/);
      const d = preflight(k, 'hex', { WALG_DISABLED: '1' });
      assert.equal(d.status, 10, k);
      assert.match(d.stderr, /WARNING.*NO backups/);
    }
  });

  it('the entrypoint refuses to exec postgres on a bad key and appends a no-op archive_command when disabled', () => {
    const bin = path.join(tmp, 'bin');
    spawnSync('mkdir', ['-p', bin]);
    const stub = path.join(bin, 'docker-entrypoint.sh');
    writeFileSync(stub, '#!/bin/sh\necho "EXEC $*"\n');
    chmodSync(stub, 0o755);
    // The wrapper calls the preflight by its image path; point a copy of it there through sed.
    const wrapper = path.join(tmp, 'entrypoint.sh');
    writeFileSync(
      wrapper,
      read('docker/postgres/entrypoint.sh').replace(
        '/usr/local/bin/walg-preflight.sh',
        path.join(infra, 'docker/postgres/walg-preflight.sh'),
      ),
    );
    const run = (env) =>
      spawnSync('sh', [wrapper, 'postgres', '-c', 'config_file=x'], {
        env: { PATH: `${bin}:${process.env.PATH}`, WALG_LIBSODIUM_KEY_TRANSFORM: 'hex', ...env },
        encoding: 'utf8',
      });
    const bad = run({ WALG_LIBSODIUM_KEY_PATH: keyFile('raw2.key', Buffer.alloc(32, 62)) });
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stdout, /EXEC/);
    const off = run({ WALG_LIBSODIUM_KEY_PATH: '/dev/null', WALG_DISABLED: '1' });
    assert.equal(off.status, 0);
    assert.match(off.stdout, /EXEC postgres -c config_file=x -c archive_command=\/bin\/true/);
    const good = run({ WALG_LIBSODIUM_KEY_PATH: keyFile('ok.key', HEX) });
    assert.match(good.stdout, /EXEC postgres -c config_file=x\n/);
  });
});

// Row: age|lastArchived|failed|archived|failingSeconds|uptime|walBytes|archivingEnabled
describe('walg-wal-push-check.sh', () => {
  const bin = path.join(tmp, 'psqlbin');
  spawnSync('mkdir', ['-p', bin]);
  const psql = path.join(bin, 'psql');
  writeFileSync(
    psql,
    '#!/bin/sh\ncase "$*" in *pg_logical_emit_message*) exit 0 ;; esac\necho "$STUB_ROW"\n',
  );
  chmodSync(psql, 0o755);
  const GB = 1073741824;
  const check = (row, env = {}) =>
    spawnSync('bash', [path.join(infra, 'scripts/backup/walg-wal-push-check.sh')], {
      env: { PATH: `${bin}:${process.env.PATH}`, STUB_ROW: row, ...env },
      encoding: 'utf8',
    });

  it('passes for a healthy archiver', () => {
    assert.equal(check(`20|2026-12-01T00:00:00Z|0|50|0|9000|${GB}|t`).status, 0);
  });
  it('fails for recent failures and no successes', () => {
    const r = check(`-1||40|0|900|900|${GB}|t`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ALERT/);
    assert.match(r.stderr, /archive failing/);
  });
  it('fails when failures follow the last success for longer than WALG_ARCHIVE_FAIL_MINUTES', () => {
    assert.equal(
      check(`700|2026-12-01T00:00:00Z|9|50|700|9000|${GB}|t`, { WAL_MAX_AGE_SECONDS: '9999' })
        .status,
      1,
    );
    assert.equal(
      check(`700|2026-12-01T00:00:00Z|9|50|700|9000|${GB}|t`, {
        WAL_MAX_AGE_SECONDS: '9999',
        WALG_ARCHIVE_FAIL_MINUTES: '30',
      }).status,
      0,
    );
  });
  it('fails when archived_count is 0 ten minutes after start', () => {
    const r = check(`-1||0|0|0|700|${GB}|t`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /archived_count=0/);
    assert.equal(check(`-1||0|0|0|100|${GB}|t`).status, 1); // never archived: SLO age check
  });
  it('fails when pg_wal exceeds PG_WAL_ALERT_GB', () => {
    const r = check(`20|2026-12-01T00:00:00Z|0|50|0|9000|${21 * GB}|t`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /PG_WAL_ALERT_GB=20/);
    assert.equal(
      check(`20|2026-12-01T00:00:00Z|0|50|0|9000|${21 * GB}|t`, { PG_WAL_ALERT_GB: '30' }).status,
      0,
    );
  });
  it('still alerts on pg_wal size when archiving is disabled, and is otherwise ok', () => {
    assert.equal(check(`-1||0|0|0|9000|${GB}|f`).status, 0);
    assert.equal(check(`-1||0|0|0|9000|${25 * GB}|f`).status, 1);
  });
});

describe('timers, docs and compose wiring', () => {
  it('ships the archive-check (minutely) and base-backup (nightly) units', () => {
    assert.match(read('systemd/causedeck-walg-archive-check.timer'), /OnCalendar=minutely/);
    assert.match(
      read('systemd/causedeck-walg-archive-check.service'),
      /backup run --rm backup walg-wal-push-check\.sh/,
    );
    assert.match(
      read('systemd/causedeck-walg-basebackup.timer'),
      /OnCalendar=\*-\*-\* 19:30:00 UTC/,
    );
    assert.match(
      read('systemd/causedeck-walg-basebackup.service'),
      /backup run --rm backup walg-basebackup\.sh/,
    );
    assert.match(read('runbooks/restore.md'), /infra\/systemd\//);
  });
  it('states the key format next to WALG_KEY_FILE and in the runbook', () => {
    for (const f of [
      'docker/env/prod.env.example',
      'docker/env/staging.env.example',
      'docker/env/db.env.example',
    ]) {
      assert.match(
        read(f),
        /64 hex characters[\s\S]{0,200}openssl rand -hex 32[\s\S]{0,300}WALG_KEY_FILE=/,
        f,
      );
    }
    for (const f of [
      'docker/compose.prod.yml',
      'docker/compose.db.yml',
      'docker/postgres/wal-g.env.example',
      'runbooks/restore.md',
    ]) {
      assert.match(read(f), /openssl rand -hex 32/, f);
      assert.match(read(f), /without limit/i, f);
    }
  });
  it('wires the preflight into the image and WALG_DISABLED into compose', () => {
    assert.match(
      read('docker/postgres/Dockerfile'),
      /ENTRYPOINT \["sh", "\/usr\/local\/bin\/entrypoint\.sh"\]/,
    );
    assert.match(read('docker/compose.prod.yml'), /WALG_DISABLED: \$\{WALG_DISABLED:-0\}/);
  });
});
