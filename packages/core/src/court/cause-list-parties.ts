// Cause-list party history (#631, D-053), behind `conflicts.cause_list_history`. The party names of
// the rows the workspace's own watches matched (matched-only rule, docs/product/09 §8.4: other
// advocates' rows are never stored) are kept per workspace so the conflict check (#500) can see who
// the chamber has met in court. Two hard lines apply at ingest, before anything is written:
//  - the statutory identity bans: a row in a category where the law forbids publishing a party's
//    identity or where the hearing is in camera (POCSO, rape and sexual offences, juvenile justice,
//    matrimonial and family matters) is dropped whole;
//  - court-ordered masking: a case with a row in `cause_list_party_mask` is dropped, and masking a
//    case purges the names already stored for it in every workspace.
// Nothing else is stored: no list body, no advocates, no judges. Counts only are returned.
import { schema, withWorkspace, type Database, type Transaction } from '@causedeck/db';
import { isEnabled } from '@causedeck/flags';
import { and, eq, sql } from 'drizzle-orm';

import { invalid } from '../shared/errors.ts';

const { causeListParty, causeListPartyMask } = schema;

type Db = Database | Transaction;

export const CONFLICTS_CAUSE_LIST_HISTORY_FLAG = 'conflicts.cause_list_history';

const MAX_PARTIES_PER_ROW = 20;
const MAX_NAME_LENGTH = 300;
const MIN_NAME_LENGTH = 3;

/** The slice of a parsed list row this module reads. */
export interface PartyRow {
  matchKey: string | null;
  caseTypeRaw?: string | null;
  stageRaw?: string | null;
  parties?: string | null | undefined;
}

// Categories whose party identities the law keeps out of public lists (POCSO s.23, IPC 228A and the
// BNS equivalents, Juvenile Justice Act s.74) and the in-camera matrimonial and family matters
// (Hindu Marriage Act s.22, Family Courts Act s.11).
const BANNED_CATEGORIES: readonly RegExp[] = [
  /\bpocso\b|protection of children from sexual/i,
  /\b(?:u\/s|sec(?:tion)?s?\.?|s\.)\s*(?:376|354|509|228\s*a|6[3-9]|70)\b/i,
  /\brape\b|\bsexual\s+(?:assault|offences?|harassment)\b/i,
  /\bjuvenile\b|\bchild(?:ren)? in conflict with (?:the )?law\b|\bJJ\s+act\b/i,
  /\bmatrimonial\b|\bdivorce\b|\brestitution of conjugal\b|\bhindu marriage\b|\bfamily courts?\b/i,
  /\bH\.?M\.?O\.?P\b|\bO\.?P\.?\s*\(\s*HMA\s*\)|\bmat(?:rimonial)?\.?\s*(?:appeal|app)\b/i,
  /\bin[\s-]camera\b/i,
];

/** Whether the row falls in a category whose party names may not be kept. Pure. */
export function isIdentityBanned(row: PartyRow): boolean {
  const text = [row.caseTypeRaw, row.stageRaw, row.parties].filter(Boolean).join(' ');
  return BANNED_CATEGORIES.some((re) => re.test(text));
}

/** The party names a row prints, split on `vs`, trimmed and de-duplicated. Pure. */
export function partyNames(parties: string | null | undefined): string[] {
  if (!parties) return [];
  const names = parties
    .split(/\s+(?:vs?\.?|versus)\s+/i)
    .map((part) =>
      part
        .replace(/^\s*\d+\s*[.)]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((name) => name.length >= MIN_NAME_LENGTH && name.length <= MAX_NAME_LENGTH);
  return [...new Set(names)].slice(0, MAX_PARTIES_PER_ROW);
}

export interface RecordPartiesDeps {
  db: Db;
  /** Whether the flag is on for the workspace; defaults to the flag service. */
  flagEnabled?: (workspaceId: string) => Promise<boolean>;
}

export interface RecordPartiesInput {
  workspaceId: string;
  sourceId: string;
  publicationId: string | null;
  /** ISO date of the list. */
  listDate: string;
  /** Only the workspace's own matched rows. */
  rows: readonly PartyRow[];
}

export interface RecordPartiesReport {
  stored: number;
  /** Rows dropped by the identity-ban filter. */
  banned: number;
  /** Rows dropped by a court-ordered mask. */
  masked: number;
}

/** Keep the party names of the matched rows that pass both hard lines. No-op while the flag is off. */
export async function recordCauseListParties(
  deps: RecordPartiesDeps,
  input: RecordPartiesInput,
): Promise<RecordPartiesReport> {
  const report: RecordPartiesReport = { stored: 0, banned: 0, masked: 0 };
  if (input.rows.length === 0) return report;
  const on = await (
    deps.flagEnabled ??
    ((workspaceId) => isEnabled(CONFLICTS_CAUSE_LIST_HISTORY_FLAG, { workspaceId }))
  )(input.workspaceId);
  if (!on) return report;

  return withWorkspace(deps.db, { workspaceId: input.workspaceId }, async (tx) => {
    const masks = new Set(
      (
        await tx
          .select({ matchKey: causeListPartyMask.matchKey })
          .from(causeListPartyMask)
          .where(eq(causeListPartyMask.sourceId, input.sourceId))
      ).map((m) => m.matchKey),
    );
    const values: (typeof causeListParty.$inferInsert)[] = [];
    for (const row of input.rows) {
      if (row.matchKey === null) continue;
      if (isIdentityBanned(row)) {
        report.banned += 1;
        continue;
      }
      if (masks.has(row.matchKey)) {
        report.masked += 1;
        continue;
      }
      for (const partyName of partyNames(row.parties)) {
        values.push({
          workspaceId: input.workspaceId,
          sourceId: input.sourceId,
          matchKey: row.matchKey,
          listDate: input.listDate,
          partyName,
          publicationId: input.publicationId,
        });
      }
    }
    if (values.length > 0) {
      const inserted = await tx
        .insert(causeListParty)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: causeListParty.id });
      report.stored = inserted.length;
    }
    return report;
  });
}

/**
 * Record a court-ordered mask on a case and purge the names already kept for it, in every
 * workspace (through the owner-defined `app_cause_list_party_purge`, 0068-style). Returns the
 * count of names purged.
 */
export async function maskCauseListParties(
  deps: { db: Db },
  input: { sourceId: string; matchKey: string; orderRef: string },
): Promise<{ purged: number }> {
  const matchKey = input.matchKey.trim();
  const orderRef = input.orderRef.trim();
  if (matchKey === '' || orderRef === '')
    throw invalid('A case key and the order reference are required');
  await deps.db
    .insert(causeListPartyMask)
    .values({ sourceId: input.sourceId, matchKey, orderRef })
    .onConflictDoNothing();
  const rows = await deps.db.execute<{ purged: number }>(
    sql`select app_cause_list_party_purge(${input.sourceId}, ${matchKey}) as purged`,
  );
  return { purged: Number(rows[0]?.purged ?? 0) };
}
