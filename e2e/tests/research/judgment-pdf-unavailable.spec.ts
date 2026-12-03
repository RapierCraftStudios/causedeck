// Judgment PDF source unavailable (#1274), CI only: a judgment whose original is not stored but
// located in an AWS Open Data archive (`pdf_locator`) offers "Download PDF"; when the dataset bucket
// cannot give the member (here an archive key that does not exist, so the fetch fails whether or not
// the runner has network), the download answers with a redirect back to the reader that shows the
// "source unavailable" notice, not an error page or raw JSON. Fictional data only; the row is removed after.
import { createHash, randomUUID } from 'node:crypto';

import { DRAFTING_WORKSPACE } from '../../fixtures/drafting-data.ts';
import { expect, test } from '../../fixtures/index.ts';
import { withSql } from '../lifecycle/helpers.ts';
import { contentReady } from '../shell/helpers.ts';

test.describe('judgment pdf source unavailable', () => {
  test('shows the source unavailable notice when the original cannot be fetched', async ({
    page,
    asUser,
    db,
  }) => {
    const judgmentId = randomUUID();
    const sha256 = createHash('sha256').update(`e2e-pdf-unavailable:${judgmentId}`).digest('hex');
    const pages = [{ pageNo: 1, text: '1. The appeal is allowed.' }];
    await withSql(db.name, async (sql) => {
      const provenance = {
        url: `https://demo.causedeck.test/corpus/${judgmentId}`,
        fetchedAt: '2026-01-01T00:00:00.000Z',
        sha256,
        sourceId: 'demo.corpus',
        sourceVersion: 'v1',
        tierUsed: 'http',
        costDollars: 0,
      };
      const locator = {
        bucket: 'indian-supreme-court-judgments',
        archiveKey: `data/tar/year=2099/e2e-missing-${judgmentId}.tar`,
        member: 'e2e-missing.pdf',
        offset: 512,
        size: 1024,
        sha256,
      };
      await sql`
        insert into judgment (id, source_id, court, neutral_citation, judgment_date, sha256,
          provenance, page_text, redacted_text, redaction_version, case_title, title_masked,
          court_level, pdf_locator)
        values (${judgmentId}, 'demo.corpus', 'SC', '2099 INSC 1', '2099-01-01', ${sha256},
          ${sql.json(provenance)}, ${sql.json(pages)}, ${sql.json(pages)}, 2,
          'X (fictional) v. State', false, 'supreme_court', ${sql.json(locator)})`;
    });
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await asUser('owner', {
        workspace: DRAFTING_WORKSPACE,
        path: `research/judgments/${judgmentId}`,
      });
      await contentReady(page);
      const download = page.locator('[data-slot="reader-download"]');
      await expect(download).toBeVisible();
      const href = await download.getAttribute('href');
      await page.goto(href ?? '');
      await expect(page).toHaveURL(/pdf=unavailable/);
      await expect(page.locator('[data-slot="reader-pdf-unavailable"]')).toContainText(
        'could not be fetched',
      );
      await expect(page.locator('[data-slot="reader-page"]').first()).toBeVisible();
    } finally {
      await withSql(db.name, async (sql) => {
        await sql`delete from judgment where id = ${judgmentId}`;
      });
    }
  });
});
