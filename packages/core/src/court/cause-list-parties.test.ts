// Cause-list party history (#631): the identity-ban filter, court-ordered masking, the flag, and the
// conflict check over the stored names.
import { schema } from '@causedeck/db';
import { inWorkspace, withTestDb } from '@causedeck/db/testing';
import { seedTwoTenants } from '@causedeck/db/testing/two-tenants';
import { describe, expect, it } from 'vitest';

import { checkConflicts } from '../conflicts/index.ts';

import {
  isIdentityBanned,
  maskCauseListParties,
  partyNames,
  recordCauseListParties,
} from './cause-list-parties.ts';

const SOURCE = 'in.ka.karnataka-hc.bengaluru:cause_list';
const on = () => Promise.resolve(true);
const off = () => Promise.resolve(false);

describe('identity-ban filter', () => {
  it.each([
    ['Spl.C. (POCSO) 12/2026', ''],
    ['Crl.P 55/2026', 'u/s 376 IPC'],
    ['Crl.A 9/2026', 'Section 228A'],
    ['JCL 3/2026', 'Juvenile Justice Board appeal'],
    ['HMOP 41/2026', ''],
    ['MFA 7/2026', 'Family Court appeal, divorce'],
    ['WP 1/2026', 'to be heard in-camera'],
  ])('drops %s %s', (caseTypeRaw, stageRaw) => {
    expect(isIdentityBanned({ matchKey: 'k', caseTypeRaw, stageRaw })).toBe(true);
  });

  it.each([
    ['WP 376/2026', 'Admission'],
    ['Crl.P 55/2026', 'Orders, bail under 438 CrPC'],
    ['RFA 12/2026', 'Final hearing'],
    ['WP 70/2026', 'Fresh matters'],
  ])('keeps %s %s', (caseTypeRaw, stageRaw) => {
    expect(isIdentityBanned({ matchKey: 'k', caseTypeRaw, stageRaw })).toBe(false);
  });

  it('splits printed parties', () => {
    expect(partyNames('1. Acme Traders vs State of Karnataka')).toEqual([
      'Acme Traders',
      'State of Karnataka',
    ]);
    expect(partyNames('A v. B')).toEqual([]);
    expect(partyNames(undefined)).toEqual([]);
  });
});

describe('recordCauseListParties', () => {
  const rows = [
    { matchKey: 'WP/1/2026', caseTypeRaw: 'WP', parties: 'Hist Traders vs State of Karnataka' },
    { matchKey: 'SC/2/2026', caseTypeRaw: 'Spl.C. (POCSO)', parties: 'Banned Person vs State' },
    { matchKey: 'WP/3/2026', caseTypeRaw: 'WP', parties: 'Masked Person vs State' },
  ];
  const input = (workspaceId: string) => ({
    workspaceId,
    sourceId: SOURCE,
    publicationId: null,
    listDate: '2026-11-02',
    rows,
  });

  it('stores nothing while the flag is off', async () => {
    await withTestDb(async (tx) => {
      const { a } = await seedTwoTenants(tx);
      const report = await recordCauseListParties({ db: tx, flagEnabled: off }, input(a.id));
      expect(report).toEqual({ stored: 0, banned: 0, masked: 0 });
      const stored = await inWorkspace(tx, a.id, (s) => s.select().from(schema.causeListParty));
      expect(stored.filter((r) => r.sourceId === SOURCE && r.matchKey.startsWith('WP/'))).toEqual(
        [],
      );
    });
  });

  it('drops banned categories and masked cases at ingest, and a mask purges stored names', async () => {
    await withTestDb(async (tx) => {
      const { a, b } = await seedTwoTenants(tx);
      await tx.insert(schema.causeListPartyMask).values({
        sourceId: SOURCE,
        matchKey: 'WP/3/2026',
        orderRef: 'Order dated 2026-10-30',
      });
      const report = await recordCauseListParties({ db: tx, flagEnabled: on }, input(a.id));
      expect(report).toEqual({ stored: 2, banned: 1, masked: 1 });
      const names = (await inWorkspace(tx, a.id, (s) => s.select().from(schema.causeListParty)))
        .filter((r) => r.sourceId === SOURCE && r.matchKey.startsWith('WP/'))
        .map((r) => r.partyName)
        .sort();
      expect(names).toEqual(['Hist Traders', 'State of Karnataka']);

      // A later order masks the first case: B's copy and A's are both purged.
      await recordCauseListParties(
        { db: tx, flagEnabled: on },
        { ...input(b.id), rows: [rows[0] as (typeof rows)[number]] },
      );
      const masked = await maskCauseListParties(
        { db: tx },
        { sourceId: SOURCE, matchKey: 'WP/1/2026', orderRef: 'Order dated 2026-11-01' },
      );
      expect(masked.purged).toBe(4);
      const left = await inWorkspace(tx, a.id, (s) => s.select().from(schema.causeListParty));
      expect(left.filter((r) => r.matchKey === 'WP/1/2026')).toEqual([]);
    });
  });
});

describe('checkConflicts over the cause-list history', () => {
  it('reports history hits only while the flag is on', async () => {
    await withTestDb(async (tx) => {
      const { a, ua } = await seedTwoTenants(tx);
      await recordCauseListParties(
        { db: tx, flagEnabled: on },
        {
          workspaceId: a.id,
          sourceId: SOURCE,
          publicationId: null,
          listDate: '2026-11-02',
          rows: [{ matchKey: 'WP/9/2026', caseTypeRaw: 'WP', parties: 'Murugan Ilango vs State' }],
        },
      );
      const actor = { workspaceId: a.id, userId: ua };
      const parties = [{ name: 'Ilango Murugan', side: 'adverse' as const }];
      const withFlag = await checkConflicts({ db: tx, flagEnabled: on }, actor, { parties });
      expect(withFlag.historyHits.map((h) => h.matchKey)).toEqual(['WP/9/2026']);
      const without = await checkConflicts({ db: tx, flagEnabled: off }, actor, { parties });
      expect(without.historyHits).toEqual([]);
    });
  });
});
