// Citation checker service (#77, DR-2). `checkDraft` extracts the citations of one immutable draft
// version, resolves them through the configured resolver under the workspace's rate limit and daily
// budget, classifies each and upserts one `authority` row per citation (idempotent on
// `(draft_version_id, block_id, span)`). Statuses belong to the version: a new version has no rows
// until it is checked, so a stale status is never shown as current. Only the citation string, the
// status, a canonical URL and a short title are stored. Draft text never reaches a log; citation
// strings are logged at debug level only, without matter identifiers.
import {
  checkCitations,
  extractCitations,
  validateBlockTree,
  type Block,
  type CitationResolver,
  type ExtractedCitation,
  type RateLimiter,
} from '@causedeck/drafting';
import { isUuid, schema, withWorkspace, type Queryable, type Transaction } from '@causedeck/db';
import type { Logger } from '@causedeck/observability';
import type {
  CitationKind,
  CitationReason,
  CitationReport,
  CitationStatus,
} from '@causedeck/validators/citation';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';

import { record } from '../audit/index.ts';
import { createCorpusResolver } from '../citations/index.ts';
import { invalid, notFound } from '../shared/errors.ts';

import { asDraftMember, requireDraft, type DraftActor } from './policy.ts';

const { authority, draftVersion, judgment } = schema;

/**
 * The stored judgment behind each source URL (#1191), so the studio opens a cited judgment in the
 * in-app reader instead of its provenance URL (often an archive member no browser opens). The
 * `judgment` table is the global corpus (no workspace_id); a URL shared by more than one judgment
 * is ambiguous and left out.
 */
export async function judgmentIdsBySourceUrl(
  db: Queryable,
  urls: readonly (string | null)[],
): Promise<Map<string, string>> {
  const cited = await citedJudgmentsBySourceUrl(db, urls);
  return new Map([...cited].map(([url, j]) => [url, j.id]));
}

/** The stored judgment behind a cited source URL, with what the studio shows about its text (#1172). */
export interface CitedJudgment {
  id: string;
  /** `judgment.pinpoint_state`: `pending-pdf` labels the citation "page pending". */
  pinpointState: 'verified' | 'pending-pdf';
  /** `judgment.attribution`: the dataset credit its licence requires; null when none. */
  attribution: string | null;
}

/** `judgmentIdsBySourceUrl` with each judgment's pinpoint state and attribution (#1172). */
export async function citedJudgmentsBySourceUrl(
  db: Queryable,
  urls: readonly (string | null)[],
): Promise<Map<string, CitedJudgment>> {
  const wanted = [...new Set(urls.filter((u): u is string => u !== null && u !== ''))];
  if (wanted.length === 0) return new Map();
  const found = await db
    .select({
      id: judgment.id,
      url: sql<string>`${judgment.provenance}->>'url'`,
      pinpointState: judgment.pinpointState,
      attribution: judgment.attribution,
    })
    .from(judgment)
    .where(inArray(sql`${judgment.provenance}->>'url'`, wanted));
  const byUrl = new Map<string, CitedJudgment | null>();
  for (const row of found) {
    byUrl.set(
      row.url,
      byUrl.has(row.url)
        ? null
        : {
            id: row.id,
            pinpointState: row.pinpointState === 'pending-pdf' ? 'pending-pdf' : 'verified',
            attribution: row.attribution ?? null,
          },
    );
  }
  const cited = new Map<string, CitedJudgment>();
  for (const [url, j] of byUrl) if (j !== null) cited.set(url, j);
  // A draft cites a judgment whose pages are not confirmed yet: fetch its PDF (#1173), best effort.
  const pending = [...cited.values()].filter((j) => j.pinpointState === 'pending-pdf');
  if (pending.length > 0) {
    const { enqueuePdfBackfill } = await import('../jobs/definitions/corpus-pdf-backfill.ts');
    await enqueuePdfBackfill(pending.map((j) => j.id));
  }
  return cited;
}

function blocksOf(content: unknown): Block[] {
  const parsed = validateBlockTree(content);
  if (!parsed.ok) throw invalid('Invalid draft content');
  return parsed.blocks;
}

/** A member (access is checked) or the job runner acting for the workspace. */
export type CitationActor = DraftActor | { workspaceId: string; system: true };

export interface CheckDraftDeps {
  db: Queryable;
  /** The corpus resolver (#1136) when omitted; the mock only when a caller passes it. */
  resolver?: CitationResolver;
  limiter?: RateLimiter;
  /** External resolver calls a workspace may make per IST day; unlimited when omitted. */
  dailyBudget?: number;
  now?: () => Date;
  log?: Pick<Logger, 'debug' | 'info'>;
}

export type AuthorityRow = typeof authority.$inferSelect;

const IST_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Rows whose last check should be repeated: a throttle or an outage is not an answer. */
const RETRYABLE: readonly CitationReason[] = ['throttled', 'resolver_unavailable'];

const spanKey = (blockId: string, span: readonly [number, number]) =>
  `${blockId}:${String(span[0])}-${String(span[1])}`;

function isSystem(actor: CitationActor): actor is { workspaceId: string; system: true } {
  return 'system' in actor;
}

interface LoadedVersion {
  blocks: Block[];
  rows: AuthorityRow[];
  usedToday: number;
}

async function loadVersion(
  tx: Transaction,
  workspaceId: string,
  draftVersionId: string,
  dayStart: Date,
  sourceName: string,
): Promise<{ draftId: string } & LoadedVersion> {
  const [version] = await tx
    .select({ draftId: draftVersion.draftId, content: draftVersion.content })
    .from(draftVersion)
    .where(and(eq(draftVersion.workspaceId, workspaceId), eq(draftVersion.id, draftVersionId)))
    .limit(1);
  if (version === undefined) throw notFound('Version not found');
  const rows = await tx
    .select()
    .from(authority)
    .where(
      and(eq(authority.workspaceId, workspaceId), eq(authority.draftVersionId, draftVersionId)),
    );
  const [used] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(authority)
    .where(
      and(
        eq(authority.workspaceId, workspaceId),
        gte(authority.checkedAt, dayStart),
        sql`${authority.resolution}->>'source' = ${sourceName}`,
      ),
    );
  return {
    draftId: version.draftId,
    blocks: blocksOf(version.content),
    rows,
    usedToday: used?.n ?? 0,
  };
}

/** The pinpoint as stored: only the parts the citation names. */
function storedPinpoint(p: {
  para?: number | undefined;
  paraEnd?: number | undefined;
  page?: number | undefined;
}): {
  para?: number;
  paraEnd?: number;
  page?: number;
} {
  return {
    ...(p.para === undefined ? {} : { para: p.para }),
    ...(p.paraEnd === undefined ? {} : { paraEnd: p.paraEnd }),
    ...(p.page === undefined ? {} : { page: p.page }),
  };
}

export function reportFromRows(
  draftVersionId: string,
  rows: readonly AuthorityRow[],
  judgmentIds: ReadonlyMap<string, string | CitedJudgment> = new Map(),
): CitationReport {
  const counts = { verified: 0, not_found: 0, unknown: 0 };
  let throttled = 0;
  const items = [...rows]
    .sort((a, b) => a.blockId.localeCompare(b.blockId) || a.span[0] - b.span[0])
    .map((row) => {
      const status = row.status as CitationStatus;
      counts[status] += 1;
      if (row.resolution.reason === 'throttled') throttled += 1;
      const found = row.sourceUrl === null ? undefined : judgmentIds.get(row.sourceUrl);
      const cited = typeof found === 'string' ? { id: found } : found;
      const judgmentId = cited?.id;
      const pagePending =
        cited !== undefined && 'pinpointState' in cited && cited.pinpointState === 'pending-pdf';
      const attribution =
        cited !== undefined &&
        'attribution' in cited &&
        cited.attribution !== null &&
        cited.attribution !== ''
          ? cited.attribution
          : undefined;
      return {
        id: row.id,
        blockId: row.blockId,
        span: row.span,
        raw: row.rawText,
        normalized: row.normalized,
        kind: row.kind as CitationKind,
        status,
        ...(row.sourceUrl === null ? {} : { sourceUrl: row.sourceUrl }),
        ...(judgmentId === undefined ? {} : { judgmentId }),
        ...(pagePending ? { pagePending: true as const } : {}),
        ...(attribution === undefined ? {} : { attribution }),
        ...(row.resolution.title === undefined ? {} : { title: row.resolution.title }),
        ...(row.resolution.reason === undefined
          ? {}
          : { reason: row.resolution.reason as CitationReason }),
        ...(row.resolution.pinpoint === undefined ? {} : { pinpoint: row.resolution.pinpoint }),
        ...(row.resolution.quote === undefined ? {} : { quoteChecked: row.resolution.quote }),
      };
    });
  return { draftVersionId, items, counts, throttled };
}

async function readRows(tx: Transaction, workspaceId: string, draftVersionId: string) {
  return tx
    .select()
    .from(authority)
    .where(
      and(eq(authority.workspaceId, workspaceId), eq(authority.draftVersionId, draftVersionId)),
    );
}

/**
 * Check the citations of one draft version and store the result. A member needs `draft.write` on the
 * draft; the job passes `{ workspaceId, system: true }`. Citations already answered (not throttled
 * and not unavailable) are kept, so a rerun resolves only what is still open.
 */
export async function checkDraft(
  deps: CheckDraftDeps,
  actor: CitationActor,
  draftVersionId: string,
): Promise<CitationReport> {
  const { workspaceId } = actor;
  if (!isUuid(workspaceId) || !isUuid(draftVersionId)) throw notFound('Version not found');
  const now = deps.now ?? (() => new Date());
  const resolver = deps.resolver ?? createCorpusResolver({ db: deps.db });
  const dayStart = new Date(`${IST_DAY.format(now())}T00:00:00+05:30`);

  const loaded = isSystem(actor)
    ? await withWorkspace(deps.db, { workspaceId }, (tx) =>
        loadVersion(tx, workspaceId, draftVersionId, dayStart, resolver.name),
      )
    : await asDraftMember(deps.db, actor, async (tx, reader, settings) => {
        const found = await loadVersion(tx, workspaceId, draftVersionId, dayStart, resolver.name);
        await requireDraft(tx, reader, settings, found.draftId, 'draft.write');
        return found;
      });

  const stored = new Map(loaded.rows.map((row) => [spanKey(row.blockId, row.span), row]));
  const open: ExtractedCitation[] = [];
  const all = extractCitations(loaded.blocks);
  for (const item of all) {
    const row = stored.get(spanKey(item.blockId, item.span));
    const reason = row?.resolution.reason as CitationReason | undefined;
    if (row === undefined || (reason !== undefined && RETRYABLE.includes(reason))) open.push(item);
  }

  const checked = await checkCitations(open, {
    resolver,
    workspaceId,
    ...(deps.limiter ? { limiter: deps.limiter } : {}),
    ...(deps.dailyBudget === undefined
      ? {}
      : { budgetRemaining: Math.max(0, deps.dailyBudget - loaded.usedToday) }),
  });
  for (const item of checked)
    deps.log?.debug({ citation: item.normalized, status: item.verdict.status }, 'citation checked');

  const checkedAt = now();
  const rows = await withWorkspace(deps.db, { workspaceId }, async (tx) => {
    for (const item of checked) {
      const { verdict } = item;
      const resolution = {
        ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
        ...(verdict.title === undefined ? {} : { title: verdict.title }),
        ...(verdict.similarity === undefined ? {} : { similarity: verdict.similarity }),
        ...(item.resolved ? { source: resolver.name } : {}),
        // Where the citation points and whether its quote was found; never the quote text.
        ...(item.pinpoint === undefined ? {} : { pinpoint: storedPinpoint(item.pinpoint) }),
        ...(verdict.quoteChecked === undefined ? {} : { quote: verdict.quoteChecked }),
      };
      const values = {
        workspaceId,
        draftVersionId,
        blockId: item.blockId,
        span: item.span,
        rawText: item.raw,
        normalized: item.normalized,
        kind: item.kind,
        resolution,
        status: verdict.status,
        sourceUrl: verdict.sourceUrl ?? null,
        checkedAt,
      };
      await tx
        .insert(authority)
        .values(values)
        .onConflictDoUpdate({
          target: [authority.draftVersionId, authority.blockId, authority.span],
          set: {
            rawText: values.rawText,
            normalized: values.normalized,
            kind: values.kind,
            resolution: values.resolution,
            status: values.status,
            sourceUrl: values.sourceUrl,
            checkedAt: values.checkedAt,
          },
        });
    }
    const current = await readRows(tx, workspaceId, draftVersionId);
    const report = reportFromRows(draftVersionId, current);
    await record(
      {
        db: tx,
        workspaceId,
        actor: isSystem(actor)
          ? { userId: null, kind: 'system' }
          : { userId: actor.userId, kind: 'user' },
      },
      {
        action: 'draft.citations.checked',
        target: { kind: 'draft_version', id: draftVersionId },
        metadata: { ...report.counts, throttled: report.throttled, total: report.items.length },
      },
    );
    return current;
  });
  deps.log?.info(
    { workspaceId, draftVersionId, citations: rows.length },
    'draft citations checked',
  );
  return reportFromRows(
    draftVersionId,
    rows,
    await citedJudgmentsBySourceUrl(
      deps.db,
      rows.map((r) => r.sourceUrl),
    ),
  );
}

/** The stored statuses of one version (`draft.read`); nothing is resolved. */
export async function getCitationReport(
  deps: { db: Queryable },
  actor: DraftActor,
  input: { draftVersionId: string },
): Promise<CitationReport> {
  if (!isUuid(input.draftVersionId)) throw notFound('Version not found');
  return asDraftMember(deps.db, actor, async (tx, reader, settings) => {
    const [version] = await tx
      .select({ draftId: draftVersion.draftId })
      .from(draftVersion)
      .where(
        and(
          eq(draftVersion.workspaceId, reader.workspaceId),
          eq(draftVersion.id, input.draftVersionId),
        ),
      )
      .limit(1);
    if (version === undefined) throw notFound('Version not found');
    await requireDraft(tx, reader, settings, version.draftId, 'draft.read');
    const rows = await readRows(tx, reader.workspaceId, input.draftVersionId);
    return reportFromRows(
      input.draftVersionId,
      rows,
      await citedJudgmentsBySourceUrl(
        tx,
        rows.map((r) => r.sourceUrl),
      ),
    );
  });
}
