// The source registry table (#478, D-048): court and notice sources cannot hold the captcha tier,
// and the 0065 backfill gave every access_mode_registry adapter an uncleared court source while
// leaving access_mode_registry itself intact.
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { source } from '../schema/source-registry.ts';
import { withTestDb } from '../testing/index.ts';

const base = { baseUrl: 'https://x.example.test', owner: 'o' };

describe('source', () => {
  it.each(['court', 'notice'] as const)('rejects %s + captcha with the CHECK', async (kind) => {
    await withTestDb(async (tx) => {
      const error: unknown = await tx
        .transaction((sp) =>
          sp.insert(source).values({ ...base, id: `t.${kind}`, kind, maxTier: 'captcha' }),
        )
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      const cause = ((error as { cause?: unknown }).cause ?? error) as { constraint_name?: string };
      expect(cause.constraint_name).toBe('source_no_captcha_chk');
    });
  });

  it('accepts a news source on the captcha tier', async () => {
    await withTestDb(async (tx) => {
      await tx.insert(source).values({ ...base, id: 't.news', kind: 'news', maxTier: 'captcha' });
    });
  });

  it('backfills one uncleared court source per access_mode_registry adapter', async () => {
    await withTestDb(async (tx) => {
      const missing = await tx.execute(sql`
        select distinct r.adapter_id from access_mode_registry r
        left join source s on s.id = r.adapter_id
        where s.id is null or s.kind <> 'court'`);
      expect(missing.length).toBe(0);
      const cleared = await tx.execute(sql`
        select id from source where kind = 'court' and (cleared_at is not null or terms_status <> 'pending')
          and id in (select adapter_id from access_mode_registry)`);
      expect(cleared.length).toBe(0);
    });
  });

  it('seeds the notice sources uncleared with a terms URL in the notes (#584)', async () => {
    await withTestDb(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select id from source
         where kind = 'notice' and id like '%.notices'
           and cleared_at is null and terms_status = 'pending' and counsel_status = 'pending'
           and max_tier <> 'captcha' and notes like '%http%'
         order by id`);
      const ids = rows.map((r) => r.id);
      for (const id of [
        'in.sc.notices',
        'in.tn.madras-hc.notices',
        'in.ka.karnataka-hc.notices',
        'in.tn.chennai-district.notices',
        'in.ka.bengaluru-district.notices',
        'in.tn.bctnp.notices',
        'in.ka.ksbc.notices',
        'in.gov.egazette.notices',
      ])
        expect(ids).toContain(id);
    });
  });

  it('seeds the district case-status sources per state uncleared (#636)', async () => {
    await withTestDb(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select id from source
         where id like 'in.%.district:case_status' and kind = 'court'
           and cleared_at is null and max_tier <> 'captcha'
         order by id`);
      expect(rows.map((r) => r.id)).toEqual(
        ['dl', 'ka', 'mh', 'tn', 'up'].map((st) => `in.${st}.district:case_status`),
      );
    });
  });

  it('clears bulk captcha with ref D-053 only for the launch-court advocate searches (#492)', async () => {
    await withTestDb(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select id from source
         where captcha_bulk_cleared and captcha_bulk_approval_ref = 'D-053'
           and cleared_at is null and kill_switch = false
         order by id`);
      expect(rows.map((r) => r.id)).toEqual([
        'in.ka.karnataka-hc.bengaluru:advocate_search',
        'in.tn.district:advocate_search',
        'in.tn.madras-hc.chennai:advocate_search',
      ]);
      const stray = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from source
         where captcha_bulk_cleared
           and id not in ('in.tn.madras-hc.chennai:advocate_search',
             'in.ka.karnataka-hc.bengaluru:advocate_search', 'in.tn.district:advocate_search')`);
      expect(stray[0]?.n).toBe(0);
    });
  });
});
