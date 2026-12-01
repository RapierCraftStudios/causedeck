import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createEnv } from '../index.ts';

const workflows = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '.github',
  'workflows',
);

/** The job's text: from `  <job>:` to the next two-space-indented key. */
function jobText(file: string, job: string): string {
  const text = readFileSync(path.join(workflows, file), 'utf8');
  const start = text.search(new RegExp(`^  ${job}:`, 'm'));
  expect(start, `${file} job ${job}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:/m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Job-level `env:` entries plus the `echo "KEY=..." >>"$GITHUB_ENV"` secrets, with generated values. */
function jobEnv(file: string, job: string): Record<string, string> {
  const text = jobText(file, job);
  const env: Record<string, string> = {};
  const block = /^ {4}env:\n((?: {6}.*\n|\s*#.*\n)+)/m.exec(text)?.[1] ?? '';
  for (const [, key = '', value = ''] of block.matchAll(
    /^ {6}([A-Z][A-Z0-9_]*): '?([^'\n]*)'?\s*$/gm,
  )) {
    if (!value.includes('${{')) env[key] = value;
  }
  for (const [, key = ''] of text.matchAll(/echo "([A-Z][A-Z0-9_]*)=[^"]*" >>"\$GITHUB_ENV"/g)) {
    env[key] = key === 'KEK_BASE64' ? Buffer.alloc(32, 9).toString('base64') : 'a1'.repeat(32);
  }
  return env;
}

describe('ci workflow env', () => {
  it.each([
    ['e2e.yml', 'lighthouse'],
    ['perf.yml', 'perf'],
  ])('%s job %s passes server env validation in production', (file, job) => {
    const env = jobEnv(file, job);
    expect(env.NODE_ENV).toBe('production');
    expect(() => createEnv(env)).not.toThrow();
  });

  it('a production env without STATUS_SIGNING_KEY is still rejected', () => {
    const env = jobEnv('e2e.yml', 'lighthouse');
    delete env.STATUS_SIGNING_KEY;
    expect(() => createEnv(env)).toThrow(/STATUS_SIGNING_KEY/);
  });
});
