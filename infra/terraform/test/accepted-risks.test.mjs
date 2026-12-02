import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const lines = execFileSync(
  'grep',
  ['-rn', '--include=*.tf', ['checkov', 'skip'].join(':'), 'infra/terraform'],
  {
    encoding: 'utf8',
  },
)
  .trim()
  .split('\n');
const doc = readFileSync('docs/engineering/infra-accepted-risks.md', 'utf8');

test('every checkov skip cites a T-INFRA id', () => {
  assert.equal(lines.length, 20);
  for (const l of lines) assert.match(l, /skip=[A-Z0-9_]+:T-INFRA-\d\d /, l);
});

test('every cited T-INFRA id is in the register', () => {
  for (const id of new Set(lines.flatMap((l) => l.match(/T-INFRA-\d\d/g)))) {
    assert.ok(doc.includes(`| ${id} |`), `${id} missing from register`);
  }
});

test('every tflint-ignore is documented in the register', () => {
  const ignores = execFileSync(
    'grep',
    ['-rn', '--include=*.tf', ['tflint', 'ignore'].join('-'), 'infra/terraform'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  assert.equal(ignores.length, 3);
  for (const l of ignores) {
    const file = l
      .split(':')[0]
      .replace('infra/terraform/modules/', '')
      .replace(/\/(variables)\.tf$/, '/$1.tf');
    assert.ok(doc.includes(file), `${file} missing from register`);
  }
});
