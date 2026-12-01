// Guards the visual baseline review (#1250): every >=5% image in the ledger has a disposition, and
// each image the ledger calls a regression has a baseline file on disk (the old one is kept).
import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const root = new URL('../../__screenshots__/', import.meta.url);
const rows = readFileSync(new URL('REVIEW-1250.md', root), 'utf8')
  .split('\n')
  .filter((line) => /^\| chromium-/.test(line))
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('visual baseline review ledger', () => {
  it('lists the large-delta images, each with an accepted or regression disposition', () => {
    expect(rows.length).toBeGreaterThan(0);
    for (const [, image, , disposition] of rows) {
      expect(image).toMatch(/\.png$/);
      expect(disposition).toMatch(/^(accepted|REGRESSION)/);
    }
  });

  it('keeps a baseline file for every listed image', () => {
    for (const [, image] of rows) expect(existsSync(new URL(image ?? '', root))).toBe(true);
  });

  it('gives every regression a reason and a [type:e2e] follow-up', () => {
    const regressions = rows.filter((row) => (row[3] ?? '').startsWith('REGRESSION'));
    expect(regressions.length).toBeGreaterThan(0);
    for (const row of regressions) expect(row[3]).toContain('[type:e2e]');
  });
});
