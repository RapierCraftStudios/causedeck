// Stale-matter attention (#70): the matters list shows an attention badge with a count; it opens the
// flag list with evidence grouped by rule; `s` snoozes, `Enter` opens the evidence, `Esc` closes.
// `@a11y` runs axe (zero serious or critical violations) in both themes; `@visual` compares
// baselines per viewport x theme project. Runs in CI only.
import { existsSync } from 'node:fs';

import type { Page } from '@playwright/test';

import type { AsUser } from '../../fixtures/auth.ts';
import { expect, test } from '../../fixtures/index.ts';
import { shellReady } from '../shell/helpers.ts';

async function openMatters(page: Page, asUser: AsUser) {
  await asUser('owner', { path: 'matters' });
  await expect(page.getByRole('heading', { level: 1, name: 'Matters' })).toBeVisible();
  await shellReady(page);
}

// The flag list ("Since 2026-12-01", "No next date since …") and the matters table's Updated column
// render the server's real date, so the shot changed every day. Pin them to the date the committed
// baselines show (regenerated 2026-12-01, run 46603537713) rather than regenerating every baseline.
const BASELINE_ISO = '2026-12-01';
const BASELINE_DAY = '01 Dec 2026';
async function pinDates(page: Page) {
  await page.evaluate(
    ([iso, day]) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        const next = text
          .replace(/\b\d{4}-\d{2}-\d{2}\b/g, iso)
          .replace(/\b\d{2} [A-Z][a-z]{2} \d{4}\b/g, day);
        if (next !== text) n.textContent = next;
      }
    },
    [BASELINE_ISO, BASELINE_DAY] as const,
  );
}

test.describe('stale-matter attention', () => {
  test(
    'the badge opens the flags grouped by rule, operable by keyboard',
    { tag: ['@a11y', '@visual'] },
    async ({ page, asUser }, testInfo) => {
      await openMatters(page, asUser);
      const badge = page.locator('[data-attention-badge]');
      await expect(badge).toBeVisible();
      await badge.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 3 }).first()).toBeVisible();
      // Like the other @visual shots: compare only once a baseline exists (e2e/README.md).
      const baseline = testInfo.snapshotPath('attention-open.png', { kind: 'screenshot' });
      if (testInfo.config.updateSnapshots !== 'none' || existsSync(baseline)) {
        await pinDates(page);
        await expect(page).toHaveScreenshot('attention-open.png');
      }

      const item = page.getByRole('listitem').first();
      await item.focus();
      await page.keyboard.press('s');
      await expect(page.getByLabel('Reason')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByLabel('Reason')).toBeHidden();
    },
  );
});
