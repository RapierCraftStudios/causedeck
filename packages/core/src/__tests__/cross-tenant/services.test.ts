// Cross-tenant core services (#19, #209): user `ub`, working in workspace B, calls every exported
// `@causedeck/core` service with workspace A's ids and must get NOT_FOUND or FORBIDDEN (`denies`),
// nothing of A's (`rls-empty`), or a result scoped to itself (`self-scoped`). `caller-checked`
// services are covered through the caller that checks. A's rows must be unchanged afterwards.
// The cases are driven by the registry in `@causedeck/db/testing/cross-tenant-registry`, so a
// registered service without a case here fails.
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { Mailer } from '@causedeck/auth/mailer';
import { Secret } from '@causedeck/config/env';
import { schema, TenancyError, withUser, type Database, type Transaction } from '@causedeck/db';
import { seedPlans } from '@causedeck/db/seed/plans';
import { seedForumCatalogue } from '@causedeck/db/seed/forum-catalogue';
import { createDb, inWorkspace, testDatabaseUrls, withTestDb } from '@causedeck/db/testing';
import {
  ACTIVATION_SERVICE_TESTS,
  BILLING_SERVICE_TESTS,
  SERVICE_TESTS,
} from '@causedeck/db/testing/cross-tenant-registry';
import { buildHearing } from '@causedeck/db/testing/matter-graph-fixtures';
import { seedTwoTenants, type TwoTenants } from '@causedeck/db/testing/two-tenants';
import { createLogger } from '@causedeck/observability';
import { and, eq } from 'drizzle-orm';
import { createMemoryObjectStore } from '@causedeck/storage';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { captureConfigFromProcess } from '../../capture/index.ts';
import { TRACKED_CASE_PRICE_PAISE } from '@causedeck/billing/plans';

import {
  listCompletedLearnModules,
  markLearnModuleDone,
  unmarkLearnModule,
} from '../../activation/index.ts';
import {
  countTrackedCases,
  getTrackedCaseCharge,
  invalidateEntitlements,
} from '../../billing/index.ts';
import * as core from '../../index.ts';
import {
  composeUpdate,
  getDraft,
  listDrafts,
  recordCopied,
  recordShared,
  saveEdit,
} from '../../outward/index.ts';

import { seedCorpusJudgment, seedStatute } from './corpus-citations.fixture.ts';

const THIS_FILE = 'packages/core/src/__tests__/cross-tenant/services.test.ts';
const mailer: Mailer = { send: () => Promise.resolve() };
const APP_URL = 'http://localhost:3000';
const send = { mailer, appUrl: APP_URL };
const logger = createLogger({
  service: 'test',
  level: 'silent',
  destination: new Writable({
    write: (_c, _e, cb) => {
      cb();
    },
  }),
});

interface Fixture extends TwoTenants {
  tx: Transaction;
  /** Run `fn` as `ub` inside workspace B's scope. */
  asB: <T>(fn: (s: Transaction) => Promise<T>) => Promise<T>;
  /** A's viewer member (seed row) and A's pending invitation. */
  aMember: { memberId: string; userId: string };
  aInvitation: { invitationId: string; token: string };
}

/** Rejects with a WorkspaceError whose code is NOT_FOUND or FORBIDDEN. */
async function expectDenied(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected NOT_FOUND or FORBIDDEN').toBeInstanceOf(core.WorkspaceError);
  expect(['NOT_FOUND', 'FORBIDDEN']).toContain((error as core.WorkspaceError).code);
}

/** News (#481): rejects with a NewsError FORBIDDEN (the caller is not a member of the workspace). */
async function expectNewsDenied(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected a news FORBIDDEN').toBeInstanceOf(core.NewsError);
  expect((error as core.NewsError).code).toBe('FORBIDDEN');
}

async function aNewsPref(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.newsPref).where(eq(schema.newsPref.workspaceId, f.a.id)),
  );
}

async function aWorkspaceRow(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.organization).where(eq(schema.organization.id, f.a.id)),
  );
}

async function aMembers(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ id: schema.member.id, role: schema.member.role, status: schema.member.status })
      .from(schema.member)
      .orderBy(schema.member.id),
  );
}

async function aLedger(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({
        id: schema.contributionLedger.id,
        copy: schema.contributionLedger.contributedDocumentId,
      })
      .from(schema.contributionLedger)
      .orderBy(schema.contributionLedger.id),
  );
}

/** B opts in to contribution, so only the document's owner (A) stands between B and the row. */
async function bOptsIn(f: Fixture) {
  await inWorkspace(f.tx, f.b.id, (s) =>
    s
      .insert(schema.workspaceSettings)
      .values({ workspaceId: f.b.id, contributePublicCourtDocuments: true })
      .onConflictDoUpdate({
        target: schema.workspaceSettings.workspaceId,
        set: { contributePublicCourtDocuments: true },
      }),
  );
}

async function aInvitations(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({
        id: schema.invitation.id,
        tokenHash: schema.invitation.tokenHash,
        revokedAt: schema.invitation.revokedAt,
      })
      .from(schema.invitation),
  );
}

async function aSupportSessions(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.supportSession).orderBy(schema.supportSession.id),
  );
}

async function aHelpState(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.helpState).orderBy(schema.helpState.id),
  );
}

async function aForums(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ id: schema.forum.id, code: schema.forum.code, court: schema.forum.court })
      .from(schema.forum)
      .where(eq(schema.forum.workspaceId, f.a.id))
      .orderBy(schema.forum.id),
  );
}

/** A later parse run of A's on the two-tenant echo forum, naming a hall only A has. */
async function aProbeRun(f: Fixture) {
  const documentId = f.a.rows.adapter_parse_run?.documentId ?? '';
  const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
    s
      .insert(schema.adapterParseRun)
      .values({
        workspaceId: f.a.id,
        documentId,
        adapterId: 'echo',
        adapterVersion: '1.0.0',
        forumCode: 'test.echo.principal',
        rowsParsed: 9,
        rowsAnchored: 7,
        unmappedHeadings: 0,
        unknownCaseTypes: 0,
        hallsSeen: ['xt-a-hall'],
        hallsUnreadable: ['xt-a-hall'],
        status: 'degraded',
        createdAt: new Date(Date.now() + 60_000),
      })
      .returning(),
  );
  if (row === undefined) throw new Error('probe parse run not inserted');
  return { run: row, before: await aParseRuns(f), forums: await aForums(f) };
}

async function aParseRuns(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.adapterParseRun).orderBy(schema.adapterParseRun.id),
  );
}

async function aRestrictions(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.matterRestriction).orderBy(schema.matterRestriction.id),
  );
}

/**
 * A workspace's matter-graph rows (A's unless `workspaceId`), for before/after checks: one key per
 * table the services write (matters.ts, proceedings.ts and its links, documents.ts, state-machine.ts,
 * which writes state history, next-date.ts, which writes listings, merge-split.ts, which also
 * moves orders, obligations, tasks and edges, and people.ts, which writes persons and edges;
 * read-models.ts writes nothing).
 */
async function aGraph(f: Fixture, workspaceId = f.a.id) {
  return inWorkspace(f.tx, workspaceId, async (s) => ({
    matters: await s.select().from(schema.matter).orderBy(schema.matter.id),
    proceedings: await s.select().from(schema.proceeding).orderBy(schema.proceeding.id),
    links: await s.select().from(schema.proceedingLink).orderBy(schema.proceedingLink.id),
    stateChanges: await s
      .select()
      .from(schema.proceedingStateChange)
      .orderBy(schema.proceedingStateChange.id),
    documents: await s.select().from(schema.document).orderBy(schema.document.id),
    listings: await s.select().from(schema.listing).orderBy(schema.listing.id),
    orders: await s.select().from(schema.order).orderBy(schema.order.id),
    obligations: await s.select().from(schema.obligation).orderBy(schema.obligation.id),
    tasks: await s.select().from(schema.task).orderBy(schema.task.id),
    roleEdges: await s.select().from(schema.roleEdge).orderBy(schema.roleEdge.id),
    persons: await s.select().from(schema.person).orderBy(schema.person.id),
  }));
}

/** The matter of A's seeded proceeding (a second matter of A, besides the seeded one). */
async function aProceedingMatter(f: Fixture): Promise<string> {
  const proceedingId = f.a.rows.proceeding?.proceedingId ?? '';
  const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ matterId: schema.proceeding.matterId })
      .from(schema.proceeding)
      .where(eq(schema.proceeding.id, proceedingId)),
  );
  return row?.matterId ?? '';
}

const AT = '2026-01-01 00:00:00+00';
const none = { proceeding: [], obligation: [], task: [] };

/** Runs a mixed call (one id of B, one of A) as ub in B: CrossWorkspaceError, B unchanged. */
async function expectCrossWorkspace(f: Fixture, call: () => Promise<unknown>): Promise<void> {
  const before = await aGraph(f, f.b.id);
  await expect(call()).rejects.toBeInstanceOf(core.CrossWorkspaceError);
  expect(await aGraph(f, f.b.id)).toEqual(before);
}

/** Matter-graph deps that record every emitted event. */
function graphDeps(db: Database | Transaction) {
  const events: core.GraphEvent[] = [];
  return { deps: { db, events: { emit: (e: core.GraphEvent) => events.push(e) } }, events };
}

/** Runs `call` as ub claiming A (no scope and from B's scope) and as ub in B with A's ids. */
async function expectGraphDenied(
  f: Fixture,
  call: (db: Database | Transaction, workspaceId: string) => Promise<unknown>,
): Promise<void> {
  const before = await aGraph(f);
  await expectDenied(call(f.tx, f.a.id));
  await expectDenied(f.asB((s) => call(s, f.a.id)));
  await expectDenied(call(f.tx, f.b.id));
  expect(await aGraph(f)).toEqual(before);
}

/** People (#82): the deps of the contact services, with the events they emit. */
function peopleDeps(db: Database | Transaction) {
  const events: core.PeopleEvent[] = [];
  const graphEvents: core.GraphEvent[] = [];
  return {
    deps: {
      db,
      events: { emit: (e: core.PeopleEvent) => events.push(e) },
      graphEvents: { emit: (e: core.GraphEvent) => graphEvents.push(e) },
    },
    events,
    graphEvents,
  };
}

/** Everything the contact services can change in a workspace. */
async function aContacts(f: Fixture, workspaceId = f.a.id) {
  return inWorkspace(f.tx, workspaceId, async (s) => ({
    contacts: await s.select().from(schema.clientContact).orderBy(schema.clientContact.id),
    activities: await s
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.kind, 'contact_detail'))
      .orderBy(schema.activity.id),
    roleEdges: await s.select().from(schema.roleEdge).orderBy(schema.roleEdge.id),
  }));
}

/** A client person (the only kind a contact can belong to) of A or B, besides the seeded party. */
async function clientPersonOf(f: Fixture, workspaceId: string): Promise<string> {
  const [row] = await inWorkspace(f.tx, workspaceId, (s) =>
    s
      .insert(schema.person)
      .values({
        workspaceId,
        name: 'Client (fictional)',
        kind: 'client',
        sourceType: 'manual',
      })
      .returning({ id: schema.person.id }),
  );
  if (!row) throw new Error('client person insert returned no row');
  return row.id;
}

/** Runs `call` as ub claiming A (no scope and from B's scope) and as ub in B with A's ids. */
async function expectContactsDenied(
  f: Fixture,
  call: (db: Database | Transaction, workspaceId: string) => Promise<unknown>,
): Promise<void> {
  const before = await aContacts(f);
  await expectDenied(call(f.tx, f.a.id));
  await expectDenied(f.asB((s) => call(s, f.a.id)));
  await expectDenied(call(f.tx, f.b.id));
  expect(await aContacts(f)).toEqual(before);
}

/** Workspace B's user claiming workspace A (research, #80). */
const bActsOnA = (f: Fixture) => ({ workspaceId: f.a.id, userId: f.ub });
const aNote = (f: Fixture) => ({
  matterId: f.a.rows.research_note?.matterId ?? '',
  id: f.a.rows.research_note?.id ?? '',
});
const aNotes = (f: Fixture) =>
  inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select()
      .from(schema.researchNote)
      .where(eq(schema.researchNote.id, aNote(f).id)),
  );

const PROBE_ID = '00000000-0000-4000-8000-0000000000aa';
const PROBE_PROVENANCE = { sourceType: 'manual' } as const;

const asBInA = (f: Fixture) => ({ userId: f.ub, workspaceId: f.a.id });
const asBInB = (f: Fixture) => ({ userId: f.ub, workspaceId: f.b.id });
const aContinuityMatter = (f: Fixture) => f.a.rows.handover_note?.matterId ?? '';
async function continuityRows(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, async (s) => [
    await s.select().from(schema.handoverNote),
    await s.select().from(schema.matterView),
  ]);
}

/** A's seeded listing (canonical) and its proceeding. */
async function aListing(f: Fixture): Promise<{ listingId: string; proceedingId: string }> {
  const listingId = f.a.rows.listing?.listingId ?? '';
  const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ proceedingId: schema.listing.proceedingId })
      .from(schema.listing)
      .where(eq(schema.listing.id, listingId)),
  );
  if (!row) throw new Error("A's listing not found");
  return { listingId, proceedingId: row.proceedingId };
}

async function aHearing(f: Fixture): Promise<{ hearingId: string }> {
  const { listingId } = await aListing(f);
  const hearing = await inWorkspace(f.tx, f.a.id, (s) =>
    buildHearing(s, f.a.id, { listingId, heldOn: '2026-10-12' }),
  );
  return { hearingId: hearing.id };
}

async function aWorkspace(f: Fixture) {
  const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.organization).where(eq(schema.organization.id, f.a.id)),
  );
  return row;
}

/** A's API keys, with revocation state. */
/** The two-tenant seeder gives each workspace an endpoint and a delivery; start from none. */
async function clearWebhooks(f: Fixture) {
  for (const workspaceId of [f.a.id, f.b.id]) {
    await inWorkspace(f.tx, workspaceId, async (s) => {
      await s.delete(schema.webhookDelivery);
      await s.delete(schema.webhookEndpoint);
    });
  }
}

async function aWebhookEndpoints(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ id: schema.webhookEndpoint.id })
      .from(schema.webhookEndpoint)
      .orderBy(schema.webhookEndpoint.id),
  );
}

async function aApiKeys(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, (s) =>
    s
      .select({ id: schema.apiKey.id, revokedAt: schema.apiKey.revokedAt })
      .from(schema.apiKey)
      .orderBy(schema.apiKey.id),
  );
}

/** A's usage counters and ledger. */
async function aUsage(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, async (s) => ({
    counters: await s
      .select({ key: schema.usageCounter.key, value: schema.usageCounter.value })
      .from(schema.usageCounter)
      .orderBy(schema.usageCounter.key),
    events: await s
      .select({ id: schema.usageEvent.id, amount: schema.usageEvent.amount })
      .from(schema.usageEvent)
      .orderBy(schema.usageEvent.id),
  }));
}

async function sessionFor(tx: Transaction, userId: string, workspaceId: string): Promise<string> {
  const [row] = await tx
    .insert(schema.session)
    .values({
      userId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
      activeOrganizationId: workspaceId,
    })
    .returning({ id: schema.session.id });
  if (!row) throw new Error('session insert failed');
  return row.id;
}

/** A workspace job that records which workspaces' `job_effect` rows its handler can see. */
function probeJob(seen: string[][]) {
  return core.defineJob({
    name: 'xt.seed',
    schema: z.object({ workspaceId: z.uuid() }),
    handler: async (ctx) => {
      const rows = await ctx.db.select({ ws: schema.jobEffect.workspaceId }).from(schema.jobEffect);
      seen.push([...new Set(rows.map((r) => r.ws))]);
      const claimed = await core.once(ctx, 'xt-a-key', () => Promise.resolve('ran'));
      seen.push([claimed.skipped ? 'skipped' : 'ran']);
    },
  });
}

async function runProbe(f: Fixture, workspaceId: string) {
  const seen: string[][] = [];
  const outcome = await core.runJob(
    probeJob(seen),
    { id: randomUUID(), data: { workspaceId }, retryCount: 0 },
    { db: f.tx as unknown as Database, logger },
  );
  return { outcome, seen };
}

type Case = (f: Fixture) => Promise<void>;

// The seeded reservation expires 5 minutes after the real clock, so the usage clock is the real one.
const USAGE_NOW = new Date();

/** A request's owner email deliveries; never reached when the request is refused. */
const enqueueDelivery = () => Promise.resolve();
const aCtx = (f: Fixture) => ({ db: f.tx, workspaceId: f.a.id, now: () => USAGE_NOW });
const bCtx = (f: Fixture) => ({ db: f.tx, workspaceId: f.b.id, now: () => USAGE_NOW });

/** A's reservations, budget overrides, audit trail and usage counters. */
async function aBudgetState(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, async (s) => ({
    reservations: await s
      .select({ id: schema.usageReservation.id, amount: schema.usageReservation.amountPaise })
      .from(schema.usageReservation)
      .orderBy(schema.usageReservation.id),
    overrides: await s
      .select({ id: schema.budgetOverride.id, limit: schema.budgetOverride.limitValue })
      .from(schema.budgetOverride)
      .orderBy(schema.budgetOverride.id),
    audit: await s.select({ id: schema.auditEvent.id }).from(schema.auditEvent),
    usage: await s
      .select({ key: schema.usageCounter.key, value: schema.usageCounter.value })
      .from(schema.usageCounter),
  }));
}

/** Gives A a 100_000 paise override so A can reserve without plan seeding. */
async function budgetA(f: Fixture) {
  await core.setBudgetOverride(aCtx(f), {
    limitPaise: 100_000,
    reason: 'xt fixture',
    expiresAt: new Date(USAGE_NOW.getTime() + 86_400_000),
    staffUserId: f.ua,
  });
}

/** Rejects with TENANCY_VIOLATION: B's scope cannot be switched to A's workspace. */
async function expectTenancyViolation(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect((error as { code?: string } | undefined)?.code).toBe('TENANCY_VIOLATION');
}

async function auditIds(f: Fixture, workspaceId: string): Promise<string[]> {
  const rows = await inWorkspace(f.tx, workspaceId, (s) =>
    s.select({ id: schema.auditEvent.id }).from(schema.auditEvent),
  );
  return rows.map((r) => r.id).sort();
}

const aiCallInput: core.AiCallInput = {
  purpose: 'xt.probe',
  provider: 'mock',
  model: 'mock-1',
  region: 'ap-south-1',
  inputTokens: 1,
  outputTokens: 1,
  costPaise: 0,
  automationLevel: 1,
};

/** A recording email transport for the notification jobs. */
function recordingDeps() {
  const sent: { to: string; subject: string }[] = [];
  const deps: core.NotificationJobDeps = {
    appUrl: APP_URL,
    // 13:00Z is 18:30 in Asia/Kolkata.
    now: () => new Date('2026-10-19T13:00:00Z'),
    email: {
      provider: 'console',
      send: (message) => {
        sent.push({ to: message.to, subject: message.subject });
        return Promise.resolve({});
      },
    },
  };
  return { sent, deps };
}

async function emailOf(f: Fixture, userId: string): Promise<string> {
  const [row] = await f.tx
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, userId));
  if (!row) throw new Error('user missing');
  return row.email;
}

/** A's own case-status watch (on top of any the fixture seeds), added through the service as A's owner. */
async function addAWatch(f: Fixture) {
  await f.tx
    .insert(schema.source)
    .values({ id: 'xt.case-watch', kind: 'court', baseUrl: 'https://xt.example.test', owner: 'xt' })
    .onConflictDoNothing();
  return core.addCaseWatch(
    { db: f.tx },
    { userId: f.ua, workspaceId: f.a.id, role: 'owner' },
    {
      proceedingId: f.a.rows.proceeding?.proceedingId ?? '',
      sourceId: 'xt.case-watch',
      cnr: 'TNCH010012342024',
    },
  );
}

/** Drafts (#768): `ub` names A's draft, version and export ids, as B's member and as A's. */
function draftingCases(): Record<string, (f: Fixture) => Promise<void>> {
  const ids = (f: Fixture) => ({
    draftId: f.a.rows.draft_export?.draftId ?? '',
    versionId: f.a.rows.draft_export?.draftVersionId ?? '',
    citedVersionId: f.a.rows.authority?.draftVersionId ?? '',
    exportId: f.a.rows.draft_export?.id ?? '',
    reportVersionId: f.a.rows.draft_consistency_report?.draftVersionId ?? '',
    factVersionId: f.a.rows.draft_fact_ack?.draftVersionId ?? '',
    matterId: f.a.rows.matter?.matterId ?? '00000000-0000-4000-8000-000000000000',
  });
  const inA = (f: Fixture) => ({ workspaceId: f.a.id, userId: f.ub });
  const aState = async (f: Fixture) =>
    inWorkspace(f.tx, f.a.id, async (s) => ({
      drafts: await s.select().from(schema.draft),
      versions: await s.select().from(schema.draftVersion),
      exports: await s.select().from(schema.draftExport),
      reports: await s.select().from(schema.draftConsistencyReport),
      factAcks: await s.select().from(schema.draftFactAck),
    }));
  const unchanged = (run: (f: Fixture) => Promise<void>) => async (f: Fixture) => {
    const before = await aState(f);
    await run(f);
    expect(await aState(f)).toEqual(before);
  };
  const denied = (call: (f: Fixture, s: Transaction) => Promise<unknown>) =>
    unchanged(async (f) => {
      await expectDenied(f.asB((s) => call(f, s)));
    });
  const citationsDenied =
    (call: (f: Fixture, s: Transaction) => Promise<unknown>) => async (f: Fixture) => {
      const read = (g: Fixture) =>
        inWorkspace(g.tx, g.a.id, (s) => s.select().from(schema.authority));
      const before = await read(f);
      expect(before).toHaveLength(1);
      await expectDenied(f.asB((s) => call(f, s)));
      expect(await read(f)).toEqual(before);
    };
  return {
    createDraft: denied((f, s) =>
      core.createDraft({ db: s }, inA(f), {
        templateId: f.a.rows.draft?.templateId ?? '',
        title: 'B on A',
      }),
    ),
    renderDraft: denied((f, s) => core.renderDraft({ db: s }, inA(f), { draftId: ids(f).draftId })),
    saveVersion: denied((f, s) =>
      core.saveVersion({ db: s }, inA(f), { draftId: ids(f).draftId, content: [] }),
    ),
    listVersions: denied((f, s) =>
      core.listVersions({ db: s }, inA(f), { draftId: ids(f).draftId }),
    ),
    getDraft: denied((f, s) => core.getDraft({ db: s }, inA(f), { draftId: ids(f).draftId })),
    listDrafts: unchanged(async (f) => {
      await expectDenied(f.asB((s) => core.listDrafts({ db: s }, inA(f))));
      const own = await f.asB((s) =>
        core.listDrafts({ db: s }, { workspaceId: f.b.id, userId: f.ub }),
      );
      expect(own.map((d) => d.id)).not.toContain(ids(f).draftId);
    }),
    listTemplates: unchanged(async (f) => {
      await expectDenied(f.asB((s) => core.listTemplates({ db: s }, inA(f))));
    }),
    restoreVersion: denied((f, s) =>
      core.restoreVersion({ db: s }, inA(f), { draftId: ids(f).draftId, versionNo: 1 }),
    ),
    exportDraft: denied((f, s) => {
      const enqueue = vi.fn(() => Promise.resolve(undefined));
      return core.exportDraft({ db: s, enqueue }, inA(f), {
        draftId: ids(f).draftId,
        format: 'pdf',
      });
    }),
    // The job body names A's workspace from B's scope: it fails (tenancy or NOT_FOUND) and stores nothing.
    runDraftingExport: unchanged(async (f) => {
      const keys = {} as never;
      await expect(
        f.asB((s) =>
          core.runDraftingExport(
            { db: s, store: createMemoryObjectStore(), keys, log: logger },
            { workspaceId: f.a.id, draftVersionId: ids(f).versionId, format: 'pdf', userId: f.ub },
          ),
        ),
      ).rejects.toBeDefined();
    }),
    // Citation checker (#77): B cannot check, read or acknowledge A's citations; A's rows stay.
    checkDraft: citationsDenied((f, s) =>
      core.checkDraft({ db: s }, inA(f), ids(f).citedVersionId),
    ),
    getCitationReport: citationsDenied((f, s) =>
      core.getCitationReport({ db: s }, inA(f), { draftVersionId: ids(f).citedVersionId }),
    ),
    acknowledgeUnverified: citationsDenied((f, s) =>
      core.acknowledgeUnverified({ db: s }, inA(f), {
        draftVersionId: ids(f).citedVersionId,
        citationIds: [f.a.rows.authority?.id ?? ''],
        reason: 'B on A',
      }),
    ),
    // Authority insertion (#1142): B on A's draft proposes and inserts nothing; A's versions, copilot
    // usage and audit are unchanged.
    proposeAuthorities: async (f) => {
      const asked = () =>
        inWorkspace(f.tx, f.a.id, (s) =>
          s
            .select({ id: schema.auditEvent.id })
            .from(schema.auditEvent)
            .where(eq(schema.auditEvent.action, 'copilot.asked')),
        );
      const before = await asked();
      await denied((g, s) =>
        core.proposeAuthorities({ db: s }, inA(g), { draftId: ids(g).draftId, blockId: 'p1' }),
      )(f);
      expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'copilot.questions')).toBe(0);
      expect(await asked()).toEqual(before);
    },
    insertAuthority: async (f) => {
      const inserted = () =>
        inWorkspace(f.tx, f.a.id, (s) =>
          s
            .select({ id: schema.auditEvent.id })
            .from(schema.auditEvent)
            .where(eq(schema.auditEvent.action, 'draft.authority.inserted')),
        );
      const before = await inserted();
      await denied((g, s) =>
        core.insertAuthority({ db: s }, inA(g), {
          draftId: ids(g).draftId,
          versionId: ids(g).versionId,
          afterBlockId: 'p1',
          candidateRef: { judgmentId: randomUUID(), quote: 'x', para: 1 },
        }),
      )(f);
      expect(await inserted()).toEqual(before);
    },
    // Consistency (#78): B on A's version sees nothing, stores nothing and writes no version.
    runConsistencyCheck: denied((f, s) =>
      core.runConsistencyCheck({ db: s }, inA(f), { draftVersionId: ids(f).reportVersionId }),
    ),
    getConsistencyReport: denied((f, s) =>
      core.getConsistencyReport({ db: s }, inA(f), { draftVersionId: ids(f).reportVersionId }),
    ),
    listFindings: denied((f, s) =>
      core.listFindings({ db: s }, inA(f), { draftVersionId: ids(f).reportVersionId }),
    ),
    loadConsistencyFacts: denied((f, s) =>
      core.loadConsistencyFacts({ db: s }, inA(f), ids(f).matterId),
    ),
    // Fact-check (#914): B on A's version checks nothing, decides nothing and stores nothing.
    runFactCheck: denied((f, s) =>
      core.runFactCheck({ db: s }, inA(f), { draftVersionId: ids(f).factVersionId }),
    ),
    ignoreForMatter: denied((f, s) =>
      core.ignoreForMatter({ db: s }, inA(f), {
        draftVersionId: ids(f).factVersionId,
        claimKey: 'date:2024-01-01',
      }),
    ),
    markAsAssertion: denied((f, s) =>
      core.markAsAssertion({ db: s }, inA(f), {
        draftVersionId: ids(f).factVersionId,
        claimKey: 'date:2024-01-01',
      }),
    ),
    recordFactFix: denied((f, s) =>
      core.recordFactFix({ db: s }, inA(f), {
        fromVersionId: ids(f).factVersionId,
        toVersionId: ids(f).factVersionId,
      }),
    ),
    acknowledgeFactCheck: denied((f, s) =>
      core.acknowledgeFactCheck({ db: s }, inA(f), {
        draftVersionId: ids(f).factVersionId,
        reason: 'B on A',
        confirm: true,
      }),
    ),
    checkFactsLive: denied((f, s) =>
      core.checkFactsLive({ db: s }, inA(f), {
        matterId: ids(f).matterId,
        blocks: [{ key: 'b.0', text: 'Order dated 01/02/2024.' }],
      }),
    ),
    loadFactCheckFacts: denied((f, s) =>
      core.loadFactCheckFacts({ db: s }, inA(f), ids(f).matterId),
    ),
    applyFix: denied((f, s) =>
      core.applyFix({ db: s }, inA(f), {
        draftVersionId: ids(f).reportVersionId,
        findingId: 'name.mismatch:b.0:0',
        confirm: true,
      }),
    ),
    createDraftExportDownload: denied((f, s) =>
      core.createDraftExportDownload(
        { db: s, store: createMemoryObjectStore() },
        inA(f),
        ids(f).exportId,
      ),
    ),
  };
}

/** A's attention snoozes, to prove a B-scoped call left them unchanged. */
const aSnoozes = (f: Fixture) =>
  inWorkspace(f.tx, f.a.id, (s) =>
    s.select().from(schema.attentionSnooze).orderBy(schema.attentionSnooze.id),
  );

/** A's proof-of-value rows, to prove a B-scoped call left them unchanged (#86). */
async function aPov(f: Fixture) {
  return inWorkspace(f.tx, f.a.id, async (s) => ({
    ratings: await s.select().from(schema.preparednessRating),
    pulses: await s.select().from(schema.loadPulse),
    tests: await s.select().from(schema.contextTestResult),
    prefs: await s.select().from(schema.povPrefs),
  }));
}

/** Proof-of-value (#86): B on A's workspace is denied; A's rows are unchanged. */
function povCases(): Record<string, (f: Fixture) => Promise<void>> {
  const onA = (f: Fixture) => ({ userId: f.ub, workspaceId: f.a.id });
  const guarded = (call: (f: Fixture) => Promise<unknown>) => async (f: Fixture) => {
    const before = await aPov(f);
    await expectDenied(call(f));
    expect(await aPov(f)).toEqual(before);
  };
  const hearingId = (f: Fixture) => String(f.a.rows.preparedness_rating?.hearingId);
  const ratingId = (f: Fixture) => String(f.a.rows.preparedness_rating?.id);
  const matterId = (f: Fixture) => String(f.a.rows.context_test_result?.matterId);
  const runId = (f: Fixture) => String(f.a.rows.context_test_result?.id);
  const d = (f: Fixture) => ({ db: f.tx });
  return {
    requirePovMember: guarded((f) => core.requirePovMember(f.tx, onA(f))),
    requirePovRecorder: guarded((f) => core.requirePovRecorder(f.tx, onA(f))),
    promptsEnabled: guarded(async (f) => {
      // The service reads one member's row: B is not a member of A, so it must not answer.
      await core.requirePovMember(f.tx, onA(f));
      return core.promptsEnabled(f.tx, onA(f), String(f.a.rows.pov_prefs?.memberId));
    }),
    getPovPrefs: guarded((f) => core.getPovPrefs(d(f), onA(f))),
    setPovPrefs: guarded((f) => core.setPovPrefs(d(f), onA(f), { promptsEnabled: true })),
    listPov: guarded((f) => core.listPov(d(f), onA(f))),
    deleteOwnRating: guarded((f) => core.deleteOwnRating(d(f), onA(f), { ratingId: ratingId(f) })),
    povAggregate: guarded((f) => core.povAggregate(d(f), onA(f))),
    computePreparedKept: guarded((f) => core.computePreparedKept(d(f), onA(f), {})),
    obligationHealth: guarded((f) => core.obligationHealth(d(f), onA(f), {})),
    preparednessSeries: guarded((f) => core.preparednessSeries(d(f), onA(f), {})),
    loadSeries: guarded((f) => core.loadSeries(d(f), onA(f), {})),
    getPracticeInsights: guarded((f) => core.getPracticeInsights(d(f), onA(f))),
    buildPovReport: guarded((f) => core.buildPovReport(d(f), onA(f))),
    shouldPrompt: guarded((f) => core.shouldPrompt(d(f), onA(f), { hearingId: hearingId(f) })),
    recordPreparedness: guarded((f) =>
      core.recordPreparedness(d(f), onA(f), { hearingId: hearingId(f), rating: 1 }),
    ),
    recordSkip: guarded((f) => core.recordSkip(d(f), onA(f), { hearingId: hearingId(f) })),
    dueForPulse: guarded((f) => core.dueForPulse(d(f), onA(f))),
    recordLoadPulse: guarded((f) =>
      core.recordLoadPulse(d(f), onA(f), { demand: 1, worry: 1, effort: 1 }),
    ),
    dismissLoadPulse: guarded((f) => core.dismissLoadPulse(d(f), onA(f))),
    startContextTest: guarded((f) =>
      core.startContextTest(d(f), onA(f), { matterId: matterId(f) }),
    ),
    answerQuestion: guarded((f) =>
      core.answerQuestion(d(f), onA(f), {
        runId: runId(f),
        question: 'next_date',
        correct: true,
        atMs: 1,
      }),
    ),
    finishContextTest: guarded((f) => core.finishContextTest(d(f), onA(f), { runId: runId(f) })),
  };
}

const CASES: Record<string, Case> = {
  addCauseListWatch: async (f) => {
    // ub's watch lands in B; A has no watch from it.
    await core.addCauseListWatch(
      { db: f.tx },
      { userId: f.ub, workspaceId: f.b.id },
      {
        kind: 'brn',
        value: 'KAR/2/2000',
      },
    );
    const aWatches = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.causeListWatch));
    expect(aWatches.map((w) => w.value)).toEqual(['KAR/1/1900']);
  },
  matchNotices: async (f) => {
    // Only B has a proceeding before the catalogue forum the notice names: B gets the matches, and
    // A's rows are exactly as they were.
    const [forum] = await f.tx
      .select({ id: schema.forum.id })
      .from(schema.forum)
      .where(eq(schema.forum.code, 'in.tn.madras-hc.madurai'));
    expect(forum?.id).toBeDefined();
    const [noticeRow] = await f.tx
      .insert(schema.notice)
      .values({
        sourceId: 'in.tn.madras-hc.notices',
        forumCodes: ['in.tn.madras-hc.madurai'],
        kind: 'circular',
        title: 'XT match notice',
        issuedOn: '2026-11-02',
        url: `https://notices.example.test/xt/match/${randomUUID()}`,
        sourceType: 'adapter',
        sourceRef: 'xt',
      })
      .returning({ id: schema.notice.id });
    const noticeId = noticeRow?.id ?? '';
    const matterId = await inWorkspace(f.tx, f.b.id, async (s) => {
      const [m] = await s
        .insert(schema.matter)
        .values({ workspaceId: f.b.id, title: 'XT notice matter', practiceArea: 'civil' })
        .returning({ id: schema.matter.id });
      await s.insert(schema.proceeding).values({
        workspaceId: f.b.id,
        matterId: m?.id ?? '',
        forumId: forum?.id ?? '',
        caseTypeCode: 'WP',
        caseTypeRaw: 'W.P.',
        filingNo: 'F-XT-NOTICE',
        sourceType: 'manual',
      });
      return m?.id ?? '';
    });
    const aBefore = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.noticeMatch));
    const report = await core.matchNotices({ db: f.tx }, [
      { id: noticeId, forumCodes: ['in.tn.madras-hc.madurai'] },
    ]);
    expect(report.matches).toBeGreaterThanOrEqual(2);
    const bRows = await inWorkspace(f.tx, f.b.id, (s) =>
      s.select().from(schema.noticeMatch).where(eq(schema.noticeMatch.noticeId, noticeId)),
    );
    expect(bRows.map((r) => [r.reason, r.matterId]).sort()).toEqual(
      [
        ['forum', null],
        ['matter_forum', matterId],
      ].sort(),
    );
    const aAfter = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.noticeMatch));
    expect(aAfter).toEqual(aBefore);
  },
  notifyNoticeMatches: async (f) => {
    // A notice matched to B alerts B's members only; A's notifications are exactly as they were.
    const [noticeRow] = await f.tx
      .insert(schema.notice)
      .values({
        sourceId: 'in.tn.madras-hc.notices',
        forumCodes: ['in.tn.madras-hc.madurai'],
        kind: 'circular',
        title: 'XT alert notice',
        issuedOn: '2026-11-02',
        url: `https://notices.example.test/xt/alert/${randomUUID()}`,
        sourceType: 'adapter',
        sourceRef: 'xt',
      })
      .returning({ id: schema.notice.id });
    const noticeId = noticeRow?.id ?? '';
    const aBefore = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.notification));
    const sent = await core.notifyNoticeMatches(
      { db: f.tx, enqueueDelivery: () => Promise.resolve() },
      [{ workspaceId: f.b.id, noticeId }],
    );
    expect(sent).toBeGreaterThanOrEqual(1);
    const bRows = await inWorkspace(f.tx, f.b.id, (s) =>
      s
        .select()
        .from(schema.notification)
        .where(eq(schema.notification.dedupeKey, `notice:${noticeId}`)),
    );
    expect(bRows).toHaveLength(sent);
    const aAfter = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.notification));
    expect(aAfter).toEqual(aBefore);
  },
  listHolidayListings: async (f) => {
    // B's holiday listing is flagged for B and invisible to A.
    const [forum] = await f.tx
      .select({ id: schema.forum.id })
      .from(schema.forum)
      .where(eq(schema.forum.code, 'in.tn.madras-hc.madurai'));
    const [noticeRow] = await f.tx
      .insert(schema.notice)
      .values({
        sourceId: 'in.tn.madras-hc.notices',
        forumCodes: ['in.tn.madras-hc.madurai'],
        kind: 'holiday',
        title: 'XT holiday notice',
        issuedOn: '2026-11-02',
        effectiveOn: '2026-12-24',
        url: `https://notices.example.test/xt/holiday/${randomUUID()}`,
        sourceType: 'adapter',
        sourceRef: 'xt',
      })
      .returning({ id: schema.notice.id });
    const noticeId = noticeRow?.id ?? '';
    // The listing's date is named only by the holiday-list document (#628), not by effective_on.
    await f.tx
      .insert(schema.noticeHoliday)
      .values({ noticeId, holidayOn: '2026-12-25', name: 'XT listed holiday' });
    const listingId = await inWorkspace(f.tx, f.b.id, async (s) => {
      const [m] = await s
        .insert(schema.matter)
        .values({ workspaceId: f.b.id, title: 'XT holiday matter', practiceArea: 'civil' })
        .returning({ id: schema.matter.id });
      const [p] = await s
        .insert(schema.proceeding)
        .values({
          workspaceId: f.b.id,
          matterId: m?.id ?? '',
          forumId: forum?.id ?? '',
          caseTypeCode: 'WP',
          caseTypeRaw: 'W.P.',
          filingNo: 'F-XT-HOLIDAY',
          sourceType: 'manual',
        })
        .returning({ id: schema.proceeding.id });
      const [l] = await s
        .insert(schema.listing)
        .values({
          workspaceId: f.b.id,
          proceedingId: p?.id ?? '',
          listDate: '2026-12-25',
          listType: 'daily',
          stageRaw: 'For Orders',
          sourceType: 'manual',
        })
        .returning({ id: schema.listing.id });
      await s
        .insert(schema.noticeMatch)
        .values({ workspaceId: f.b.id, noticeId, forumId: forum?.id ?? '', reason: 'forum' });
      return l?.id ?? '';
    });
    const range = { from: '2026-12-01', to: '2026-12-31' };
    const own = await core.listHolidayListings(f.tx, f.b.id, range);
    expect(own.map((r) => [r.listingId, r.noticeId])).toEqual([[listingId, noticeId]]);
    expect(await core.listHolidayListings(f.tx, f.a.id, range)).toEqual([]);
  },
  loadCourtCalendar: async (f) => {
    // A holiday notice matched to B is on B's calendar and absent from A's.
    const forumCode = 'in.tn.madras-hc.madurai';
    const [forum] = await f.tx
      .select({ id: schema.forum.id })
      .from(schema.forum)
      .where(eq(schema.forum.code, forumCode));
    const [noticeRow] = await f.tx
      .insert(schema.notice)
      .values({
        sourceId: 'in.tn.madras-hc.notices',
        forumCodes: [forumCode],
        kind: 'holiday',
        title: 'XT calendar holiday',
        issuedOn: '2026-11-02',
        effectiveOn: '2026-12-25',
        url: `https://notices.example.test/xt/calendar/${randomUUID()}`,
        sourceType: 'adapter',
        sourceRef: 'xt',
      })
      .returning({ id: schema.notice.id });
    await inWorkspace(f.tx, f.b.id, (s) =>
      s.insert(schema.noticeMatch).values({
        workspaceId: f.b.id,
        noticeId: noticeRow?.id ?? '',
        forumId: forum?.id ?? '',
        reason: 'forum',
      }),
    );
    // A second date read out of the same notice's holiday-list document (#628).
    await f.tx.insert(schema.noticeHoliday).values({
      noticeId: noticeRow?.id ?? '',
      holidayOn: '2026-12-26',
      name: 'XT listed holiday',
    });
    // A vacation range the notice states (#650): B sees it, A does not.
    await f.tx.insert(schema.noticeVacation).values({
      noticeId: noticeRow?.id ?? '',
      fromOn: '2026-12-28',
      toOn: '2027-01-02',
      name: 'XT winter vacation',
    });
    const range = { forumCode, from: '2026-12-01', to: '2026-12-31' };
    const own = await core.loadCourtCalendar(f.tx, f.b.id, range);
    expect(own.vacations).toEqual([
      { from: '2026-12-28', to: '2027-01-02', name: 'XT winter vacation' },
    ]);
    expect([...own.holidays]).toEqual([
      ['2026-12-25', 'XT calendar holiday'],
      ['2026-12-26', 'XT listed holiday'],
    ]);
    const other = await core.loadCourtCalendar(f.tx, f.a.id, range);
    expect([...other.holidays]).toEqual([]);
    expect(other.vacations).toEqual([]);
  },
  pollOrders: async (f) => {
    // A watch that is not A's own (here B's) yields nothing in A: no fetch, no capture.
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.capture));
    const fetchSource = vi.fn();
    const report = await core.pollOrders({
      db: f.tx,
      fetcher: { fetchSource },
      store: createMemoryObjectStore(),
      config: captureConfigFromProcess(),
      jobs: { scan: vi.fn(), process: vi.fn() },
      policy: () => Promise.resolve({ baseUrl: 'https://xt.example.test' }),
      listDue: () =>
        Promise.resolve([
          {
            watchId: randomUUID(),
            workspaceId: f.a.id,
            advocateUserId: f.ub,
            sourceId: 'xt.case-watch',
          },
        ]),
    });
    expect(report).toMatchObject({ captured: 0, failed: 0 });
    expect(fetchSource).not.toHaveBeenCalled();
    const after = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.capture));
    expect(after).toEqual(before);
  },
  listCauseListWatches: async (f) => {
    // ub sees exactly B's own seeded watch, never A's.
    const own = await core.listCauseListWatches(
      { db: f.tx },
      { userId: f.ub, workspaceId: f.b.id },
    );
    const bIds = (
      await inWorkspace(f.tx, f.b.id, (s) => s.select().from(schema.causeListWatch))
    ).map((w) => w.id);
    const aIds = (
      await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.causeListWatch))
    ).map((w) => w.id);
    expect(own.map((w) => w.id)).toEqual(bIds);
    expect(own.some((w) => aIds.includes(w.id))).toBe(false);
  },
  removeCauseListWatch: async (f) => {
    const [watch] = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.causeListWatch));
    await expectDenied(
      core.removeCauseListWatch(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.b.id },
        watch?.id ?? '',
      ),
    );
    const after = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.causeListWatch));
    expect(after).toHaveLength(1);
  },
  addCaseWatch: async (f) => {
    // ub cannot watch A's proceeding; A gains no watch.
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    await expectDenied(
      core.addCaseWatch(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.b.id, role: 'owner' },
        { proceedingId: aProceeding, sourceId: 'xt.case-watch', cnr: 'TNCH010012342024' },
      ),
    );
    const aWatches = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.caseWatch));
    expect(aWatches.some((w) => w.advocateUserId === f.ub)).toBe(false);
  },
  checkConflicts: async (f) => {
    // A's client is a stored party of A only: B's check for the same name finds nothing, A's does.
    const { matterId } = await inWorkspace(f.tx, f.a.id, async (s) => {
      const [m] = await s
        .insert(schema.matter)
        .values({ workspaceId: f.a.id, title: 'XT conflict matter', practiceArea: 'civil' })
        .returning({ matterId: schema.matter.id });
      const [p] = await s
        .insert(schema.person)
        .values({
          workspaceId: f.a.id,
          name: 'Murugan Ilango',
          kind: 'client',
          sourceType: 'manual',
        })
        .returning({ id: schema.person.id });
      await s.insert(schema.roleEdge).values({
        workspaceId: f.a.id,
        kind: 'represents',
        fromPersonId: p?.id ?? '',
        matterId: m?.matterId ?? '',
        sourceType: 'manual',
      });
      return { matterId: m?.matterId ?? '' };
    });
    const parties = [{ name: 'முருகன் இளங்கோ', side: 'adverse' as const }];
    const asB = await core.checkConflicts(
      { db: f.tx },
      { workspaceId: f.b.id, userId: f.ub },
      { parties },
    );
    expect(asB.hits).toEqual([]);
    const asA = await core.checkConflicts(
      { db: f.tx },
      { workspaceId: f.a.id, userId: f.ua },
      { parties },
    );
    expect(asA.hits.map((h) => h.matterId)).toEqual([matterId]);
    const aMatters = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.matter));
    expect(aMatters.filter((m) => m.id === matterId)).toHaveLength(1);
  },
  recordCauseListParties: async (f) => {
    // A records a name under A's scope: B's check sees none of it, A's check finds it, A is unchanged.
    const sourceId = 'in.ka.karnataka-hc.bengaluru:cause_list';
    const report = await core.recordCauseListParties(
      { db: f.tx, flagEnabled: () => Promise.resolve(true) },
      {
        workspaceId: f.a.id,
        sourceId,
        publicationId: null,
        listDate: '2026-11-02',
        rows: [
          { matchKey: 'WP/77/2026', parties: 'Xtenant Historic Traders vs State of Karnataka' },
        ],
      },
    );
    expect(report.stored).toBe(2);
    const parties = [{ name: 'Xtenant Historic Traders', side: 'adverse' as const }];
    const on = () => Promise.resolve(true);
    const asB = await core.checkConflicts(
      { db: f.tx, flagEnabled: on },
      { workspaceId: f.b.id, userId: f.ub },
      { parties },
    );
    expect(asB.historyHits).toEqual([]);
    const asA = await core.checkConflicts(
      { db: f.tx, flagEnabled: on },
      { workspaceId: f.a.id, userId: f.ua },
      { parties },
    );
    expect(asA.historyHits.map((h) => h.matchKey)).toEqual(['WP/77/2026']);
    const aRows = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.causeListParty));
    expect(aRows.filter((r) => r.matchKey === 'WP/77/2026')).toHaveLength(2);
  },
  getStageAgreement: async (f) => {
    // Covered with getNextDateAgreement below: one query, B sees none of A's readings.
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    const asB = await inWorkspace(f.tx, f.b.id, (s) =>
      core.getStageAgreement(s, f.b.id, aProceeding),
    );
    expect(asB.sources).toEqual([]);
  },
  getNextDateAgreement: async (f) => {
    // A's two disagreeing proposals are a conflict for A and invisible to B; A's rows are unchanged.
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    await inWorkspace(f.tx, f.a.id, async (s) => {
      await s.insert(schema.listing).values([
        {
          workspaceId: f.a.id,
          proceedingId: aProceeding,
          listDate: '2031-03-03',
          listType: 'daily',
          stageRaw: 'XT agreement',
          sourceType: 'manual',
          confirmationState: 'proposed',
        },
        {
          workspaceId: f.a.id,
          proceedingId: aProceeding,
          listDate: '2031-03-04',
          listType: 'daily',
          stageRaw: 'XT agreement',
          sourceType: 'document',
          sourceRef: 'xt-agreement-doc',
          confirmationState: 'proposed',
        },
      ]);
    });
    const asB = await inWorkspace(f.tx, f.b.id, (s) =>
      core.getNextDateAgreement(s, f.b.id, aProceeding),
    );
    expect(asB.sources).toEqual([]);
    const asA = await inWorkspace(f.tx, f.a.id, (s) =>
      core.getNextDateAgreement(s, f.a.id, aProceeding),
    );
    expect(asA.status).toBe('conflict');
    expect(asA.groups.map((g) => g.value).sort()).toEqual(
      expect.arrayContaining(['2031-03-03', '2031-03-04']),
    );
    const stageB = await inWorkspace(f.tx, f.b.id, (s) =>
      core.getStageAgreement(s, f.b.id, aProceeding),
    );
    expect(stageB.sources).toEqual([]);
    const stageA = await inWorkspace(f.tx, f.a.id, (s) =>
      core.getStageAgreement(s, f.a.id, aProceeding),
    );
    expect(stageA.sources.length).toBeGreaterThan(0);
  },
  listCaseWatches: async (f) => {
    // ub lists nothing of A's: A's own watch is not in B's list.
    const aWatch = await addAWatch(f);
    const own = await core.listCaseWatches(
      { db: f.tx },
      { userId: f.ub, workspaceId: f.b.id, role: 'owner' },
    );
    expect(own.some((w) => w.id === aWatch.id)).toBe(false);
  },
  removeCaseWatch: async (f) => {
    const aWatch = await addAWatch(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.caseWatch));
    await expectDenied(
      core.removeCaseWatch(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.b.id, role: 'owner' },
        aWatch.id,
      ),
    );
    const after = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.caseWatch));
    expect(after.map((w) => w.id).sort()).toEqual(before.map((w) => w.id).sort());
    expect(after.some((w) => w.id === aWatch.id)).toBe(true);
  },
  record: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.record(
          { db: s, workspaceId: f.a.id, actor: { userId: f.ub, kind: 'user' } },
          { action: 'workspace.settings_viewed' },
        ),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordRoleChanged: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordRoleChanged(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          targetUserId: f.ua,
          memberId: f.aMember.memberId,
          fromRole: 'viewer',
          toRole: 'owner',
        }),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordAccessDenied: async (f) => {
    const before = await auditIds(f, f.a.id);
    // The write into A's chain fails from B's scope and is swallowed, never landing in A.
    await f.asB((s) =>
      core.recordAccessDenied(s as unknown as Database, {
        workspaceId: f.a.id,
        member: true,
        actorUserId: f.ub,
      }),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordFlagChanged: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordFlagChanged(s, {
          actorUserId: f.ub,
          key: 'xt.flag',
          workspaceId: f.a.id,
          oldValue: false,
          newValue: true,
          legalAck: false,
        }),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordExportRun: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordExportRun(
          { db: s, workspaceId: f.a.id, actor: { userId: f.ub, kind: 'user' } },
          { format: 'csv', from: '2026-01-01', to: '2026-01-31' },
        ),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordSupportSessionStarted: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordSupportSessionStarted(
          { db: s },
          { supportSessionId: randomUUID(), staffUserId: f.ub, workspaceId: f.a.id },
        ),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordSupportView: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordSupportView(
          { db: s },
          {
            supportSessionId: randomUUID(),
            staffUserId: f.ub,
            workspaceId: f.a.id,
            targets: [{ kind: 'matter', id: randomUUID() }],
            action: 'matter.read',
          },
        ),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordSupportSessionEnded: async (f) => {
    const before = await auditIds(f, f.a.id);
    await expectTenancyViolation(
      f.asB((s) =>
        core.recordSupportSessionEnded(
          { db: s },
          { supportSessionId: randomUUID(), staffUserId: f.ub, workspaceId: f.a.id },
        ),
      ),
    );
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  verifyChain: async (f) => {
    await expectTenancyViolation(f.asB((s) => core.verifyChain(s, f.a.id)));
    // B's own chain holds only B's seed event, never A's.
    const own = await f.asB((s) => core.verifyChain(s, f.b.id));
    expect(own).toEqual({ ok: true, checked: (await auditIds(f, f.b.id)).length });
  },
  authorizeAuditRead: async (f) => {
    await expectTenancyViolation(
      f.asB((s) => core.authorizeAuditRead({ db: s, workspaceId: f.a.id, userId: f.ub })),
    );
    // ub is not a member of A: denied even outside B's scope.
    await expectDenied(core.authorizeAuditRead({ db: f.tx, workspaceId: f.a.id, userId: f.ub }));
  },
  queryAudit: async (f) => {
    await expectTenancyViolation(
      f.asB((s) => core.queryAudit({ db: s, workspaceId: f.a.id, userId: f.ub })),
    );
    await expectDenied(core.queryAudit({ db: f.tx, workspaceId: f.a.id, userId: f.ub }));
    // B's feed holds only B's events.
    const own = await core.queryAudit({ db: f.tx, workspaceId: f.b.id, userId: f.ub });
    expect(own.events.map((e) => e.id).sort()).toEqual(await auditIds(f, f.b.id));
  },
  exportAudit: async (f) => {
    const before = await auditIds(f, f.a.id);
    const range = { from: new Date(0), to: new Date(Date.now() + 86_400_000) };
    await expectTenancyViolation(
      f.asB((s) =>
        core.exportAudit(
          { db: s, workspaceId: f.a.id, userId: f.ub },
          { ...range, format: 'jsonl' },
        ),
      ),
    );
    await expectDenied(
      core.exportAudit(
        { db: f.tx, workspaceId: f.a.id, userId: f.ub },
        { ...range, format: 'csv' },
      ),
    );
    // No export event (or anything else) was written to A.
    expect(await auditIds(f, f.a.id)).toEqual(before);
  },
  recordAiCall: async (f) => {
    const count = () =>
      inWorkspace(f.tx, f.a.id, (s) => s.select({ id: schema.aiCall.id }).from(schema.aiCall));
    const before = await count();
    await expectTenancyViolation(f.asB((s) => core.recordAiCall(s, f.a.id, aiCallInput)));
    expect(await count()).toEqual(before);
  },
  listMemberships: async (f) => {
    const mine = await core.listMemberships(f.tx, f.ub);
    expect(mine.map((m) => m.workspaceId)).toEqual([f.b.id]);
    const inB = await f.asB((s) => core.listMemberships(s, f.ub));
    expect(inB.map((m) => m.workspaceId)).not.toContain(f.a.id);
  },
  listWorkspacesForUser: async (f) => {
    const page = await core.listWorkspacesForUser(f.tx, f.ub, { limit: 50 });
    expect(page.data.map((w) => w.id)).toEqual([f.b.id]);
  },
  memberRole: async (f) => {
    expect(await core.memberRole(f.tx, f.ub, f.a.id)).toBeNull();
    expect(await f.asB((s) => core.memberRole(s, f.ub, f.a.id))).toBeNull();
    // Even asking about A's owner from B's scope reveals nothing.
    expect(await f.asB((s) => core.memberRole(s, f.ua, f.a.id))).toBeNull();
  },
  ownerGrace: async (f) => {
    const before = await core.ownerGrace(f.tx, f.ua, f.a.id);
    expect(before?.role).toBe('owner');
    // B's member asks about A: nothing, from the plain scope and from B's scope.
    expect(await core.ownerGrace(f.tx, f.ub, f.a.id)).toBeNull();
    expect(await f.asB((s) => core.ownerGrace(s, f.ub, f.a.id))).toBeNull();
    // Even asking about A's owner from B's scope reveals neither role nor grant time.
    expect(await f.asB((s) => core.ownerGrace(s, f.ua, f.a.id))).toBeNull();
    // A is unchanged by the attempts.
    expect(await core.ownerGrace(f.tx, f.ua, f.a.id)).toEqual(before);
  },
  requireOwner: async (f) => {
    await expectDenied(f.asB((s) => core.requireOwner(s, f.a.id, f.ub)));
    await expectDenied(f.asB((s) => core.requireOwner(s, f.a.id, f.ua)));
  },
  requireCan: async (f) => {
    await expectDenied(f.asB((s) => core.requireCan(s, f.a.id, f.ub, 'matter.read')));
    await expectDenied(f.asB((s) => core.requireCan(s, f.a.id, f.ua, 'workspace.delete')));
  },
  listMembers: async (f) => {
    expect(await f.asB((s) => core.listMembers(s, f.a.id))).toEqual([]);
  },
  changeRole: async (f) => {
    const before = await aMembers(f);
    for (const actorUserId of [f.ub, f.ua]) {
      await expectDenied(
        f.asB((s) =>
          core.changeRole(s, {
            workspaceId: f.a.id,
            actorUserId,
            memberId: f.aMember.memberId,
            role: 'owner',
          }),
        ),
      );
    }
    // B's own workspace with A's member id.
    await expectDenied(
      f.asB((s) =>
        core.changeRole(s, {
          workspaceId: f.b.id,
          actorUserId: f.ub,
          memberId: f.aMember.memberId,
          role: 'owner',
        }),
      ),
    );
    expect(await aMembers(f)).toEqual(before);
  },
  removeMember: async (f) => {
    const before = await aMembers(f);
    const sessionId = await sessionFor(f.tx, f.aMember.userId, f.a.id);
    for (const workspaceId of [f.a.id, f.b.id]) {
      await expectDenied(
        f.asB((s) =>
          core.removeMember(s, { workspaceId, actorUserId: f.ub, memberId: f.aMember.memberId }),
        ),
      );
    }
    expect(await aMembers(f)).toEqual(before);
    const [still] = await f.tx
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.id, sessionId));
    expect(still?.id).toBe(sessionId);
  },
  addProvisionedMember: async (f) => {
    const before = await aMembers(f);
    await expect(
      f.asB((s) =>
        core.addProvisionedMember(s, {
          workspaceId: f.a.id,
          email: 'xt-provisioned@example.com',
          role: 'viewer',
        }),
      ),
    ).rejects.toBeDefined();
    expect(await aMembers(f)).toEqual(before);
  },
  deactivateProvisionedMember: async (f) => {
    const before = await aMembers(f);
    await expect(
      f.asB((s) =>
        core.deactivateProvisionedMember(s, { workspaceId: f.a.id, userId: f.aMember.userId }),
      ),
    ).rejects.toBeDefined();
    expect(await aMembers(f)).toEqual(before);
  },
  prepareOwnershipTransfer: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.prepareOwnershipTransfer(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          newOwnerUserId: f.ub,
        }),
      ),
    );
    // B's owner cannot pull A's owner (not a member of B) into a transfer.
    await expectDenied(
      f.asB((s) =>
        core.prepareOwnershipTransfer(s, {
          workspaceId: f.b.id,
          actorUserId: f.ub,
          newOwnerUserId: f.ua,
        }),
      ),
    );
  },
  transferOwnership: async (f) => {
    const before = await aMembers(f);
    await expectDenied(
      f.asB((s) =>
        core.transferOwnership(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          newOwnerUserId: f.ub,
          confirmation: f.a.slug,
        }),
      ),
    );
    expect(await aMembers(f)).toEqual(before);
  },
  countBillableSeats: async (f) => {
    const seats = await f.asB((s) => core.countBillableSeats(s, f.a.id));
    expect(seats.total).toBe(0);
  },
  countOpenWork: async (f) => {
    const unregister = core.registerReassignProvider({
      name: 'xt-members',
      countOpen: async (tx, workspaceId) => {
        const rows = await tx
          .select({ id: schema.member.id })
          .from(schema.member)
          .where(eq(schema.member.organizationId, workspaceId));
        return rows.length;
      },
      reassign: () => Promise.resolve(),
    });
    try {
      expect(await f.asB((s) => core.countOpenWork(s, f.a.id, f.ua))).toBe(0);
    } finally {
      unregister();
    }
  },
  offboardMember: async (f) => {
    const before = await aMembers(f);
    const sessionId = await sessionFor(f.tx, f.aMember.userId, f.a.id);
    const writes: unknown[] = [];
    core.setAuditSink({
      write: (_tx, event) => {
        writes.push(event);
        return Promise.resolve();
      },
    });
    for (const workspaceId of [f.a.id, f.b.id]) {
      await expectDenied(
        f.asB((s) =>
          core.offboardMember(s, {
            workspaceId,
            actorUserId: f.ub,
            target: { memberId: f.aMember.memberId, userId: f.aMember.userId },
          }),
        ),
      );
    }
    // Nothing of A's changed: the member's A session (a global table) survives, no audit event.
    const [still] = await f.tx
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.id, sessionId));
    expect(still?.id).toBe(sessionId);
    expect(writes).toEqual([]);
    expect(await aMembers(f)).toEqual(before);
  },
  inviteMember: async (f) => {
    const before = await aInvitations(f);
    await expectDenied(
      f.asB((s) =>
        core.inviteMember(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          input: { email: `${randomUUID()}@example.test`, role: 'junior' },
          ...send,
        }),
      ),
    );
    expect(await aInvitations(f)).toEqual(before);
  },
  reissueInvitation: async (f) => {
    const before = await aInvitations(f);
    for (const workspaceId of [f.a.id, f.b.id]) {
      await expectDenied(
        f.asB((s) =>
          core.reissueInvitation(s, {
            workspaceId,
            actorUserId: f.ub,
            invitationId: f.aInvitation.invitationId,
            ...send,
          }),
        ),
      );
    }
    expect(await aInvitations(f)).toEqual(before);
  },
  revokeInvitation: async (f) => {
    const before = await aInvitations(f);
    for (const workspaceId of [f.a.id, f.b.id]) {
      await expectDenied(
        f.asB((s) =>
          core.revokeInvitation(s, {
            workspaceId,
            actorUserId: f.ub,
            invitationId: f.aInvitation.invitationId,
          }),
        ),
      );
    }
    expect(await aInvitations(f)).toEqual(before);
  },
  listPendingInvitations: async (f) => {
    expect(await f.asB((s) => core.listPendingInvitations(s, f.a.id))).toEqual([]);
  },
  getWorkspaceProfile: async (f) => {
    expect(await f.asB((s) => core.getWorkspaceProfile(s, f.a.id))).toBeNull();
  },
  updateWorkspaceProfile: async (f) => {
    const before = await core.getWorkspaceProfile(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) =>
        core.updateWorkspaceProfile(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          input: {
            name: 'Cross-tenant probe',
            kind: 'chamber',
            timezone: 'Asia/Kolkata',
            locale: 'en',
            practiceCity: 'Probe City',
          },
        }),
      ),
    );
    expect(await core.getWorkspaceProfile(f.tx, f.a.id)).toEqual(before);
  },
  getClerkSetup: async (f) => {
    const [clerkUser] = await f.tx
      .insert(schema.user)
      .values({ name: 'Clerk A', email: `clerk-a-${f.a.id}@example.test` })
      .returning({ id: schema.user.id });
    await inWorkspace(f.tx, f.a.id, (s) =>
      s.insert(schema.member).values({
        organizationId: f.a.id,
        userId: clerkUser?.id ?? '',
        role: 'clerk',
        clerkSetupStatus: 'pending',
      }),
    );
    // Under B's scope A's clerks are invisible; under A's they are listed.
    expect(await f.asB((s) => core.getClerkSetup(s, f.a.id))).toEqual([]);
    expect((await inWorkspace(f.tx, f.a.id, (s) => core.getClerkSetup(s, f.a.id)))[0]?.status).toBe(
      'pending',
    );
  },
  requestClerkSetupApproval: async (f) => {
    // B's owner is not a clerk of A: denied, and A's clerks stay as they were.
    const before = await core.getClerkSetup(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) => core.requestClerkSetupApproval(s, { workspaceId: f.a.id, actorUserId: f.ub })),
    );
    expect(await core.getClerkSetup(f.tx, f.a.id)).toEqual(before);
  },
  approveClerkSetup: async (f) => {
    const before = await core.getClerkSetup(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) =>
        core.approveClerkSetup(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          memberId: before[0]?.memberId ?? f.a.id,
        }),
      ),
    );
    expect(await core.getClerkSetup(f.tx, f.a.id)).toEqual(before);
  },
  getRoleSettings: async (f) => {
    await f.tx
      .update(schema.workspaceSettings)
      .set({ advocatesCanInvite: false, ownersSeeRestricted: false })
      .where(eq(schema.workspaceSettings.workspaceId, f.a.id));
    // Under B's scope A's settings row is invisible: B reads the defaults, not A's values.
    expect(await f.asB((s) => core.getRoleSettings(s, f.a.id))).toEqual(core.DEFAULT_ROLE_SETTINGS);
  },
  updateRoleSettings: async (f) => {
    const before = await core.getRoleSettings(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) =>
        core.updateRoleSettings(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          input: { advocatesCanInvite: false, ownersSeeRestrictedMatters: false },
        }),
      ),
    );
    expect(await core.getRoleSettings(f.tx, f.a.id)).toEqual(before);
  },
  listSsoProviders: async (f) => {
    await inWorkspace(f.tx, f.a.id, (s) =>
      s.insert(schema.ssoProvider).values({
        workspaceId: f.a.id,
        protocol: 'oidc',
        issuer: 'https://idp.a.example',
        domain: 'a-sso.example.com',
        config: { clientSecret: 'secret' },
        enabled: true,
        createdBy: f.ua,
      }),
    );
    // B is an owner of its own workspace but is denied A's providers.
    await expectDenied(
      f.asB((s) => core.listSsoProviders(s, { workspaceId: f.a.id, actorUserId: f.ub })),
    );
  },
  saveSsoProvider: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.saveSsoProvider(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          protocol: 'oidc',
          issuer: 'https://idp.b.example',
          domain: 'b-sso.example.com',
          settings: { clientId: 'id', clientSecret: 'secret' },
          enabled: true,
          baseUrl: 'https://app.example.com',
          sealingSecret: 'x'.repeat(32),
        }),
      ),
    );
    const rows = await f.tx
      .select({ id: schema.ssoProvider.id })
      .from(schema.ssoProvider)
      .where(eq(schema.ssoProvider.domain, 'b-sso.example.com'));
    expect(rows).toEqual([]);
  },
  deleteSsoProvider: async (f) => {
    const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
      s
        .insert(schema.ssoProvider)
        .values({
          workspaceId: f.a.id,
          protocol: 'oidc',
          issuer: 'https://idp.a.example',
          domain: 'a-del.example.com',
          config: {},
          enabled: true,
          createdBy: f.ua,
        })
        .returning({ id: schema.ssoProvider.id }),
    );
    await expectDenied(
      f.asB((s) =>
        core.deleteSsoProvider(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          providerId: row?.id ?? '',
        }),
      ),
    );
    const left = await inWorkspace(f.tx, f.a.id, (s) =>
      s
        .select({ id: schema.ssoProvider.id })
        .from(schema.ssoProvider)
        .where(eq(schema.ssoProvider.id, row?.id ?? '')),
    );
    expect(left).toHaveLength(1);
  },
  verifySsoDomain: async (f) => {
    const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
      s
        .insert(schema.ssoProvider)
        .values({
          workspaceId: f.a.id,
          protocol: 'oidc',
          issuer: 'https://idp.a.example',
          domain: 'a-verify.example.com',
          domainVerificationToken: 'token',
          config: {},
          createdBy: f.ua,
        })
        .returning({ id: schema.ssoProvider.id }),
    );
    // B cannot verify (and so bind) A's provider domain, even if the DNS record is there.
    await expectDenied(
      f.asB((s) =>
        core.verifySsoDomain(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          providerId: row?.id ?? '',
          resolver: () => Promise.resolve([[`_better-auth-token-${row?.id ?? ''}=token`]]),
        }),
      ),
    );
    const left = await inWorkspace(f.tx, f.a.id, (s) =>
      s
        .select({ at: schema.ssoProvider.domainVerifiedAt })
        .from(schema.ssoProvider)
        .where(eq(schema.ssoProvider.id, row?.id ?? '')),
    );
    expect(left).toEqual([{ at: null }]);
  },
  getPrivacySettings: async (f) => {
    await f.tx
      .update(schema.workspaceSettings)
      .set({ sensitiveDefaultRestricted: false, retentionAudioDays: 7 })
      .where(eq(schema.workspaceSettings.workspaceId, f.a.id));
    // Under B's scope A's settings row is invisible: B reads the defaults, not A's values.
    expect(await f.asB((s) => core.getPrivacySettings(s, f.a.id))).toEqual(
      core.DEFAULT_PRIVACY_SETTINGS,
    );
  },
  getAllowEvalReuse: async (f) => {
    await f.tx
      .update(schema.workspaceSettings)
      .set({ allowEvalReuse: true })
      .where(eq(schema.workspaceSettings.workspaceId, f.a.id));
    // Under B's scope A's settings row is invisible: B reads the opt-out default, not A's opt-in.
    expect(await f.asB((s) => core.getAllowEvalReuse(s, f.a.id))).toBe(false);
  },
  setAllowEvalReuse: async (f) => {
    const before = await core.getAllowEvalReuse(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) =>
        core.setAllowEvalReuse(s, { workspaceId: f.a.id, actorUserId: f.ub, allow: !before }),
      ),
    );
    expect(await core.getAllowEvalReuse(f.tx, f.a.id)).toBe(before);
  },
  updateWorkspacePrivacy: async (f) => {
    const before = await core.getPrivacySettings(f.tx, f.a.id);
    await expectDenied(
      f.asB((s) =>
        core.updateWorkspacePrivacy(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          input: { sensitiveDefaultRestricted: false, retentionAudioDays: 7 },
        }),
      ),
    );
    expect(await core.getPrivacySettings(f.tx, f.a.id)).toEqual(before);
  },
  getIntegrations: async (f) => {
    // A has a seeded ics_feed token; under B's scope it is invisible, so every kind reads as none.
    const ofA = await inWorkspace(f.tx, f.a.id, (s) => core.getIntegrations(s, f.a.id));
    expect(ofA.ics_feed).not.toBeNull();
    expect(await f.asB((s) => core.getIntegrations(s, f.a.id))).toEqual({
      ics_feed: null,
    });
  },
  rotateIntegrationToken: async (f) => {
    const hashesOfA = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s
          .select({
            kind: schema.workspaceIntegration.kind,
            hash: schema.workspaceIntegration.tokenHash,
          })
          .from(schema.workspaceIntegration)
          .where(eq(schema.workspaceIntegration.workspaceId, f.a.id)),
      );
    const before = await hashesOfA();
    expect(before).toHaveLength(1);
    await expectDenied(
      f.asB((s) =>
        core.rotateIntegrationToken(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          kind: 'ics_feed',
        }),
      ),
    );
    expect(await hashesOfA()).toEqual(before);
  },
  acceptInvitation: async (f) => {
    const error: unknown = await core
      .acceptInvitation(f.tx, { userId: f.ub, token: f.aInvitation.token })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(core.InvitationError);
    expect((error as core.InvitationError).reason).toBe('EMAIL_MISMATCH');
    expect((error as core.InvitationError).code).toBe('FORBIDDEN');
    expect(await core.memberRole(f.tx, f.ub, f.a.id)).toBeNull();
  },
  previewInvitation: async (f) => {
    const preview = await core.previewInvitation(f.tx, {
      userId: f.ub,
      token: f.aInvitation.token,
    });
    expect(preview.state).toBe('EMAIL_MISMATCH');
    expect(JSON.stringify(preview)).not.toContain('@example.test');
    expect(await core.previewInvitation(f.tx, { userId: f.ub, token: randomUUID() })).toEqual({
      state: 'INVALID',
    });
  },
  generateUniqueSlug: async (f) => {
    const slug = await f.asB((s) => core.generateUniqueSlug(s, f.a.slug));
    expect(slug).not.toBe(f.a.slug);
  },
  renameSlug: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.renameSlug(s, { workspaceId: f.a.id, actorUserId: f.ub, newSlug: 'xt-hijack' }),
      ),
    );
    // B cannot take A's current slug or A's redirect slug either.
    const historySlug = f.a.rows.workspace_slug_history?.slug ?? '';
    for (const newSlug of [f.a.slug, historySlug]) {
      const error: unknown = await f
        .asB((s) => core.renameSlug(s, { workspaceId: f.b.id, actorUserId: f.ub, newSlug }))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect((error as core.WorkspaceError).code).toBe('CONFLICT');
    }
    expect((await aWorkspace(f))?.slug).toBe(f.a.slug);
  },
  resolveSlug: () => Promise.resolve(),
  verifyCitation: async (f) => {
    const citation = `2026:MHC:${String(900000 + Math.floor(Math.random() * 99999))}`;
    await f.tx.insert(schema.judgment).values({
      sourceId: 'in.mhc.judgments',
      court: 'MHC',
      neutralCitation: citation,
      sha256: randomUUID().replaceAll('-', ''),
      provenance: {
        url: 'https://mhc.example/j/xt.pdf',
        fetchedAt: '2026-10-23T00:00:00.000Z',
        sha256: 'xt',
        sourceId: 'in.mhc.judgments',
        sourceVersion: 'v1',
        tierUsed: 'http',
        costDollars: 0,
      },
      pageText: [{ pageNo: 1, text: `${citation}\nORDER` }],
    });
    const before = await aWorkspace(f);
    // The corpus is global: A's and B's scopes see the same record, and nothing of A's changes.
    const asA = await inWorkspace(f.tx, f.a.id, (s) => core.verifyCitation(citation, { db: s }));
    const asB = await f.asB((s) => core.verifyCitation(citation, { db: s }));
    expect(asA).toMatchObject({ status: 'VERIFIED', citation, court: 'MHC' });
    expect(asB).toEqual(asA);
    expect(await core.verifyCitation('2026:MHC:1', { db: f.tx })).toMatchObject({
      status: 'UNVERIFIED',
      reason: 'not_in_corpus',
    });
    expect(await aWorkspace(f)).toEqual(before);
  },
  // The corpus citation resolver (#1135): global reads, the same answer for A and B.
  createCorpusResolver: async (f) => {
    const j = await seedCorpusJudgment(f.tx);
    const before = await aWorkspace(f);
    const request = { normalized: j.normalizedCaseNumber, kind: 'case_number' as const };
    const asA = await inWorkspace(f.tx, f.a.id, (s) =>
      core.createCorpusResolver({ db: s }).resolve(request),
    );
    const asB = await f.asB((s) => core.createCorpusResolver({ db: s }).resolve(request));
    expect(asA).toMatchObject({ kind: 'hits', hits: [{ sourceUrl: j.sourceUrl }] });
    expect(asB).toEqual(asA);
    expect(await aWorkspace(f)).toEqual(before);
  },
  verifyPinpoint: async (f) => {
    const j = await seedCorpusJudgment(f.tx);
    const before = await aWorkspace(f);
    const query = { para: 2, quote: j.quote };
    const asA = await inWorkspace(f.tx, f.a.id, (s) => core.verifyPinpoint(j.id, query, { db: s }));
    const asB = await f.asB((s) => core.verifyPinpoint(j.id, query, { db: s }));
    expect(asA).toEqual({ status: 'verified' });
    expect(asB).toEqual(asA);
    expect(await aWorkspace(f)).toEqual(before);
  },
  resolveSectionRef: async (f) => {
    const seeded = await seedStatute(owner);
    try {
      const before = await aWorkspace(f);
      const ref = { statute: seeded.statute, section: seeded.section };
      const asA = await inWorkspace(f.tx, f.a.id, (s) => core.resolveSectionRef(ref, { db: s }));
      const asB = await f.asB((s) => core.resolveSectionRef(ref, { db: s }));
      expect(asA).toMatchObject({ section: '106', heading: seeded.heading });
      expect(asB).toEqual(asA);
      expect(await aWorkspace(f)).toEqual(before);
    } finally {
      await seeded.cleanup();
    }
  },
  createWorkspace: async (f) => {
    const before = await aMembers(f);
    const created = await core.createWorkspace(f.tx, { userId: f.ub, input: { name: f.a.name } });
    expect(created.id).not.toBe(f.a.id);
    expect(created.slug).not.toBe(f.a.slug);
    expect(await aMembers(f)).toEqual(before);
    expect(await core.memberRole(f.tx, f.ub, f.a.id)).toBeNull();
  },
  softDeleteWorkspace: async (f) => {
    await expectDenied(
      f.asB((s) => core.softDeleteWorkspace(s, { workspaceId: f.a.id, actorUserId: f.ub })),
    );
    expect((await aWorkspace(f))?.deletedAt).toBeNull();
  },
  entitlements: async (f) => {
    // The seat gate trusts its callers; invite must refuse B before consulting it for A.
    const asked: string[] = [];
    core.setEntitlements({
      assertCanAddSeat: (_db, workspaceId) => {
        asked.push(workspaceId);
        return Promise.resolve();
      },
    });
    await expectDenied(
      f.asB((s) =>
        core.inviteMember(s, {
          workspaceId: f.a.id,
          actorUserId: f.ub,
          input: { email: `${randomUUID()}@example.test`, role: 'junior' },
          ...send,
        }),
      ),
    );
    await core
      .acceptInvitation(f.tx, { userId: f.ub, token: f.aInvitation.token })
      .catch(() => undefined);
    expect(asked).not.toContain(f.a.id);
  },
  runJob: async (f) => {
    const asA = await runProbe(f, f.a.id);
    expect(asA.outcome).toEqual({ status: 'completed' });
    expect(asA.seen[0]).toEqual([f.a.id]);
    const asB = await runProbe(f, f.b.id);
    expect(asB.seen[0]).toEqual([f.b.id]);
  },
  once: async (f) => {
    // A has claimed `xt-a-key`; B's claim on the same job and key is its own, and runs.
    await runProbe(f, f.a.id);
    const asB = await runProbe(f, f.b.id);
    expect(asB.seen[1]).toEqual(['ran']);
    const again = await runProbe(f, f.a.id);
    expect(again.seen[1]).toEqual(['skipped']);
  },
  enqueue: async (f) => {
    // enqueue sends the payload as given; the handler of a job enqueued for A runs scoped to A.
    const { seen } = await runProbe(f, f.a.id);
    expect(seen[0]).toEqual([f.a.id]);
    expect(seen[0]).not.toContain(f.b.id);
  },
  runNotificationDeliver: async (f) => {
    // A delivery job for B naming A's notification finds nothing, sends nothing, changes nothing.
    const { sent, deps } = recordingDeps();
    core.setNotificationJobDeps(deps);
    const notificationId = f.a.rows.notification?.notificationId ?? '';
    const before = await inWorkspace(f.tx, f.a.id, (s) =>
      s.select().from(schema.notification).where(eq(schema.notification.id, notificationId)),
    );
    const outcome = await core.runJob(
      core.notificationDeliver,
      {
        id: randomUUID(),
        data: { workspaceId: f.b.id, notificationId, channel: 'email' },
        retryCount: 0,
      },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
    expect(sent).toEqual([]);
    const after = await inWorkspace(f.tx, f.a.id, (s) =>
      s.select().from(schema.notification).where(eq(schema.notification.id, notificationId)),
    );
    expect(after).toEqual(before);
  },
  runNotificationDigest: async (f) => {
    // ua asked for daily email of system notices in A and has one pending; B's digest never
    // includes or emails it.
    const { sent, deps } = recordingDeps();
    core.setNotificationJobDeps(deps);
    await inWorkspace(f.tx, f.a.id, async (s) => {
      await s
        .insert(schema.notificationPref)
        .values({
          workspaceId: f.a.id,
          userId: f.ua,
          category: 'system.notice',
          channel: 'email',
          enabled: true,
          digest: 'daily',
        })
        .onConflictDoUpdate({
          target: [
            schema.notificationPref.workspaceId,
            schema.notificationPref.userId,
            schema.notificationPref.category,
            schema.notificationPref.channel,
          ],
          set: { enabled: true, digest: 'daily' },
        });
      await s.insert(schema.notification).values({
        workspaceId: f.a.id,
        userId: f.ua,
        category: 'system.notice',
        title: 'A only',
        createdAt: new Date('2026-10-19T10:00:00Z'),
      });
    });
    const outcome = await core.runJob(
      core.notificationDigest,
      { id: randomUUID(), data: { workspaceId: f.b.id, digestDate: '2026-10-19' }, retryCount: 0 },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
    expect(sent.map((m) => m.to)).not.toContain(await emailOf(f, f.ua));
    expect(sent).toEqual([]);
  },
  runNotificationDigestSchedule: async (f) => {
    // The scheduler lists every workspace, but hands on ids and dates only.
    const targets: core.DigestTarget[] = [];
    await core.runNotificationDigestSchedule(
      { db: f.tx, log: logger },
      {
        now: () => new Date('2026-10-19T13:00:00Z'),
        enqueue: (t) => {
          targets.push(t);
          return Promise.resolve();
        },
      },
    );
    const mine = targets.filter((t) => t.workspaceId === f.a.id || t.workspaceId === f.b.id);
    expect(mine).toHaveLength(2);
    for (const t of mine) expect(Object.keys(t).sort()).toEqual(['digestDate', 'workspaceId']);
  },
  runActivityDigestMember: async (f) => {
    // ua is not a member of B: B's per-member digest finds no one, counts nothing and sends nothing.
    const { sent, deps } = recordingDeps();
    core.setNotificationJobDeps(deps);
    const outcome = await core.runJob(
      core.activityDigestMember,
      {
        id: randomUUID(),
        data: { workspaceId: f.b.id, userId: f.ua, localDate: '2026-10-19' },
        retryCount: 0,
      },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
    expect(sent).toEqual([]);
  },
  // News digest (#481): B's member never reads, writes or marks A's preferences or digest.
  getNewsPref: async (f) => {
    await expectNewsDenied(core.getNewsPref({ db: f.tx, workspaceId: f.a.id }, { userId: f.ub }));
  },
  setNewsPref: async (f) => {
    const before = await aNewsPref(f);
    await expectNewsDenied(
      core.setNewsPref(
        { db: f.tx, workspaceId: f.a.id },
        { userId: f.ub, practiceAreas: ['tax'], forums: [], digestTime: '08:00' },
      ),
    );
    expect(await aNewsPref(f)).toEqual(before);
  },
  markNewsDigestSent: async (f) => {
    const before = await aNewsPref(f);
    await expectNewsDenied(
      core.markNewsDigestSent(
        { db: f.tx, workspaceId: f.a.id },
        { userId: f.ub, localDate: '2026-10-19' },
      ),
    );
    expect(await aNewsPref(f)).toEqual(before);
  },
  listNewsForMember: async (f) => {
    await expectNewsDenied(
      core.listNewsForMember(
        { db: f.tx, workspaceId: f.a.id },
        { userId: f.ub, since: new Date('2026-10-01T00:00:00Z') },
      ),
    );
  },
  selectNewsDigestItems: async (f) => {
    await expectNewsDenied(
      core.selectNewsDigestItems(
        { db: f.tx, workspaceId: f.a.id },
        { userId: f.ub, since: new Date('2026-10-01T00:00:00Z') },
      ),
    );
  },
  listNewsDigestRecipients: async (f) => {
    // B's recipients are B's members only: A's owner never appears.
    const users = await core.listNewsDigestRecipients(
      { db: f.tx, workspaceId: f.b.id },
      { slot: '07:30', localDate: '2026-10-19' },
    );
    expect(users).not.toContain(f.ua);
  },
  runNewsDigestMember: async (f) => {
    // ua is not a member of B: nothing is built, marked or sent.
    const { sent, deps } = recordingDeps();
    const outcome = await core.runNewsDigestMember(
      { db: f.tx as unknown as Database, log: logger } as unknown as core.JobContext,
      { workspaceId: f.b.id, userId: f.ua, localDate: '2026-10-19' },
      deps,
    );
    expect(outcome).toBe('skippedNotMember');
    expect(sent).toEqual([]);
  },
  runNewsDigest: async (f) => {
    // B's fan-out lists B's members only; A's owner is never enqueued.
    const enqueued: { userId: string }[] = [];
    await core.runNewsDigest(
      { db: f.tx as unknown as Database, log: logger } as unknown as core.JobContext,
      { workspaceId: f.b.id, localDate: '2026-10-19', slot: '07:30' },
      { enqueue: (p) => Promise.resolve(enqueued.push(p)) },
    );
    expect(enqueued.map((e) => e.userId)).not.toContain(f.ua);
  },
  runActivityDigest: async (f) => {
    // B's fan-out lists B's members only; at a slot nobody chose it enqueues nothing.
    const outcome = await core.runJob(
      core.activityDigest,
      {
        id: randomUUID(),
        data: { workspaceId: f.b.id, localDate: '2026-10-19', slot: '18:00' },
        retryCount: 0,
      },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
  },
  runActivityDigestSchedule: async (f) => {
    // The scheduler lists every workspace, but hands on ids, the local date and the slot only.
    const targets: core.ActivityDigestTarget[] = [];
    await core.runActivityDigestSchedule(
      { db: f.tx, log: logger },
      {
        now: () => new Date('2026-10-19T15:00:00Z'),
        enqueue: (t) => {
          targets.push(t);
          return Promise.resolve();
        },
      },
    );
    const mine = targets.filter((t) => t.workspaceId === f.a.id || t.workspaceId === f.b.id);
    expect(mine).toHaveLength(2);
    for (const t of mine)
      expect(Object.keys(t).sort()).toEqual(['localDate', 'slot', 'workspaceId']);
    expect(mine.every((t) => t.slot === '20:30')).toBe(true);
  },
  runNewsDigestSchedule: async (f) => {
    // The scheduler lists every workspace, but hands on ids, the local date and the slot only.
    const targets: core.NewsDigestTarget[] = [];
    await core.runNewsDigestSchedule(
      { db: f.tx, log: logger },
      {
        now: () => new Date('2026-10-19T15:00:00Z'),
        enqueue: (t) => {
          targets.push(t);
          return Promise.resolve();
        },
      },
    );
    const mine = targets.filter((t) => t.workspaceId === f.a.id || t.workspaceId === f.b.id);
    expect(mine).toHaveLength(2);
    for (const t of mine)
      expect(Object.keys(t).sort()).toEqual(['localDate', 'slot', 'workspaceId']);
  },
  restrictMatter: async (f) => {
    const aMatter = f.a.rows.matter_restriction?.matterId ?? '';
    const before = await aRestrictions(f);
    const input = { matterId: aMatter, allowedUserIds: [f.ub] };
    // ub claiming workspace A, from no scope and from B's scope; and ub's own B scope cannot reach it.
    await expectDenied(core.restrictMatter(f.tx, { userId: f.ub, workspaceId: f.a.id }, input));
    await expectDenied(
      f.asB((s) => core.restrictMatter(s, { userId: f.ub, workspaceId: f.a.id }, input)),
    );
    await expectDenied(
      f.asB((s) =>
        core.restrictMatter(s, { userId: f.ua, workspaceId: f.a.id, role: 'owner' }, input),
      ),
    );
    expect(await aRestrictions(f)).toEqual(before);
  },
  checkEligibility: async (f) => {
    await bOptsIn(f);
    const sourceId = 'xt.none';
    const before = await aLedger(f);
    // B is opted in but A's document is not B's: it is not found, never contributable.
    const outcome = await core.checkEligibility(f.tx, {
      workspaceId: f.b.id,
      documentId: f.a.rows.document?.documentId ?? '',
      sourceId,
    });
    expect(outcome).toBe('not_found');
    expect(await aLedger(f)).toEqual(before);
  },
  contributeDocument: async (f) => {
    await bOptsIn(f);
    const before = await aLedger(f);
    const error: unknown = await core
      .contributeDocument(f.tx, {
        workspaceId: f.b.id,
        documentId: f.a.rows.document?.documentId ?? '',
        sourceId: 'xt.none',
        actorUserId: f.ub,
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(core.ContributionRefused);
    expect((error as core.ContributionRefused).reason).toBe('not_found');
    expect(await aLedger(f)).toEqual(before);
  },
  withdrawContributions: async (f) => {
    const before = await aLedger(f);
    expect(before.length).toBeGreaterThan(0);
    // B withdrawing its own (none) contributions leaves A's link and A's shared copy untouched.
    await core.withdrawContributions(f.tx, f.b.id);
    expect(await aLedger(f)).toEqual(before);
    const [copy] = await f.tx
      .select({ withdrawnAt: schema.contributedDocument.withdrawnAt })
      .from(schema.contributedDocument)
      .where(eq(schema.contributedDocument.id, before[0]?.copy ?? ''));
    expect(copy?.withdrawnAt).toBeNull();
  },
  listMatterRestrictions: async (f) => {
    await expectDenied(core.listMatterRestrictions(f.tx, { userId: f.ub, workspaceId: f.a.id }));
    await expectDenied(
      f.asB((s) => core.listMatterRestrictions(s, { userId: f.ub, workspaceId: f.a.id })),
    );
    // B's own list never includes A's restriction.
    const aMatter = f.a.rows.matter_restriction?.matterId ?? '';
    const own = await core.listMatterRestrictions(f.tx, { userId: f.ub, workspaceId: f.b.id });
    expect(own.map((r) => r.matterId)).not.toContain(aMatter);
  },
  assertMatterReadable: async (f) => {
    const aMatter = f.a.rows.matter_restriction?.matterId ?? '';
    await expectDenied(
      core.assertMatterReadable(f.tx, { userId: f.ub, workspaceId: f.a.id }, aMatter),
    );
    await expectDenied(
      f.asB((s) => core.assertMatterReadable(s, { userId: f.ub, workspaceId: f.a.id }, aMatter)),
    );
    // In B's own workspace, A's restriction row does not exist: the matter reads as unrestricted.
    expect(
      await core.assertMatterReadable(f.tx, { userId: f.ub, workspaceId: f.b.id }, aMatter),
    ).toBeNull();
  },
  // Court (#34): A's custom forum (two-tenant seed row) never reaches B.
  createWorkspaceForum: async (f) => {
    const before = await aForums(f);
    const input = {
      code: `xt.probe.${randomUUID().slice(0, 8)}`,
      court: 'Probe',
      jurisdictionKind: 'other' as const,
    };
    await expectDenied(
      core.createWorkspaceForum(f.tx, { userId: f.ub, workspaceId: f.a.id }, input),
    );
    await expectDenied(
      f.asB((s) => core.createWorkspaceForum(s, { userId: f.ub, workspaceId: f.a.id }, input)),
    );
    await expectDenied(
      f.asB((s) =>
        core.createWorkspaceForum(s, { userId: f.ua, workspaceId: f.a.id, role: 'owner' }, input),
      ),
    );
    expect(await aForums(f)).toEqual(before);
  },
  listForums: async (f) => {
    await expect(f.asB((s) => core.listForums(s, f.a.id))).rejects.toBeInstanceOf(TenancyError);
    const aForum = f.a.rows.forum?.forumId ?? '';
    const own = await f.asB((s) => core.listForums(s, f.b.id, { includeDisabled: true }));
    expect(own.map((row) => row.id)).not.toContain(aForum);
    expect(own.filter((row) => row.workspaceId !== null && row.workspaceId !== f.b.id)).toEqual([]);
  },
  listForumsByCity: async (f) => {
    await expect(f.asB((s) => core.listForumsByCity(s, f.a.id, 'Chennai'))).rejects.toBeInstanceOf(
      TenancyError,
    );
    const own = await core.listForumsByCity(f.tx, f.b.id, 'Chennai', { includeDisabled: true });
    expect(own.filter((row) => row.workspaceId !== null && row.workspaceId !== f.b.id)).toEqual([]);
  },
  getForum: async (f) => {
    const aForum = f.a.rows.forum?.forumId ?? '';
    await expect(f.asB((s) => core.getForum(s, f.a.id, aForum))).rejects.toBeInstanceOf(
      TenancyError,
    );
    await expectDenied(core.getForum(f.tx, f.b.id, aForum));
    expect((await aForums(f)).map((row) => row.id)).toContain(aForum);
  },
  // Adapter health (#372): the summary is tenant-free by design; B learns no id of A's.
  getAdapterHealthSummary: async (f) => {
    const aRun = f.a.rows.adapter_parse_run?.parseRunId ?? '';
    const before = await aParseRuns(f);
    expect(before.map((row) => row.id)).toContain(aRun);
    const unscoped = await core.getAdapterHealthSummary(f.tx);
    const fromB = await f.asB((s) => core.getAdapterHealthSummary(s));
    const fromA = await inWorkspace(f.tx, f.a.id, (s) => core.getAdapterHealthSummary(s));
    expect(fromB).toEqual(unscoped);
    expect(fromA).toEqual(unscoped);
    const keys = [
      'adapterId',
      'adapterVersion',
      'runs',
      'okRuns',
      'degradedRuns',
      'failedRuns',
      'rowsParsed',
      'rowsAnchored',
    ];
    for (const row of fromB) expect(Object.keys(row).sort()).toEqual([...keys].sort());
    const text = JSON.stringify(fromB);
    for (const id of [f.a.id, aRun, f.a.rows.adapter_parse_run?.documentId ?? '']) {
      expect(text).not.toContain(id);
    }
    // Both workspaces' seeded echo runs are counted, without saying whose they are.
    const echo = fromB.find((row) => row.adapterId === 'echo' && row.adapterVersion === '1.0.0');
    expect(echo?.runs).toBeGreaterThanOrEqual(2);
    expect(await aParseRuns(f)).toEqual(before);
  },
  // Courts read models (#397): B sees none of A's parse runs, halls or custom forum.
  getCourtsIndex: async (f) => {
    const probe = await aProbeRun(f);
    await expect(f.asB((s) => core.getCourtsIndex(s, f.a.id))).rejects.toBeInstanceOf(TenancyError);
    const own = JSON.stringify(await f.asB((s) => core.getCourtsIndex(s, f.b.id)));
    for (const forum of probe.forums) {
      expect(own).not.toContain(forum.id);
      expect(own).not.toContain(`"${forum.code}"`);
    }
    expect(await aParseRuns(f)).toEqual(probe.before);
  },
  getForumDetail: async (f) => {
    const probe = await aProbeRun(f);
    const aCode = probe.forums[0]?.code ?? '';
    await expect(f.asB((s) => core.getForumDetail(s, f.a.id, aCode))).rejects.toBeInstanceOf(
      TenancyError,
    );
    await expectDenied(core.getForumDetail(f.tx, f.b.id, aCode));
    await expectDenied(f.asB((s) => core.getForumDetail(s, f.b.id, aCode)));
    expect(await aForums(f)).toEqual(probe.forums);
  },
  getAdapterStatus: async (f) => {
    const probe = await aProbeRun(f);
    await expect(f.asB((s) => core.getAdapterStatus(s, f.a.id, 'echo'))).rejects.toBeInstanceOf(
      TenancyError,
    );
    const own = await f.asB((s) => core.getAdapterStatus(s, f.b.id, 'echo'));
    expect(own.lastParse?.hallsUnreadable).not.toContain('xt-a-hall');
    expect(own.lastParse?.at.getTime()).toBeLessThan(probe.run.createdAt.getTime());
    expect(await aParseRuns(f)).toEqual(probe.before);
  },
  listHallsSeen: async (f) => {
    const probe = await aProbeRun(f);
    await expect(
      f.asB((s) => core.listHallsSeen(s, f.a.id, 'test.echo.principal')),
    ).rejects.toBeInstanceOf(TenancyError);
    const own = await f.asB((s) => core.listHallsSeen(s, f.b.id, 'test.echo.principal'));
    expect(own.map((hall) => hall.hallNo)).not.toContain('xt-a-hall');
    expect(own.every((hall) => hall.lastListAt < probe.run.createdAt)).toBe(true);
    expect(await aParseRuns(f)).toEqual(probe.before);
  },
  // Court day (#58): ub names A's workspace; every entry point is denied and A's rows stay as they were.
  getCourtDay: async (f) => {
    await expect(
      core.getCourtDay(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { date: '2026-11-02', scope: 'workspace' },
      ),
    ).rejects.toBeDefined();
  },
  getCalendarRange: async (f) => {
    const range = { from: '2026-11-02', to: '2026-11-08', scope: 'workspace' } as const;
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.listing));
    // ub names A's workspace without a seat in it: denied, for both scopes.
    await expect(
      core.getCalendarRange({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, range),
    ).rejects.toBeDefined();
    await expect(
      f.asB((s) =>
        core.getCalendarRange(
          { db: s },
          { userId: f.ub, workspaceId: f.a.id },
          { ...range, scope: 'mine' },
        ),
      ),
    ).rejects.toBeDefined();
    // ub's own workspace is readable and shows nothing of A.
    const own = await core.getCalendarRange(
      { db: f.tx },
      { userId: f.ub, workspaceId: f.b.id },
      range,
    );
    expect(own.flatMap((d) => d.entries)).toEqual([]);
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.listing))).toEqual(before);
  },
  setCurrentItem: async (f) => {
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.courtDayMarker));
    const hallId = '00000000-0000-4000-8000-000000000001';
    await expect(
      core.setCurrentItem(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { hallId, listDate: '2026-11-02', currentItem: 3 },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.courtDayMarker))).toEqual(
      before,
    );
  },
  clearCurrentItem: async (f) => {
    const hallId = '00000000-0000-4000-8000-000000000001';
    await expect(
      core.clearCurrentItem(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { hallId, listDate: '2026-11-02' },
      ),
    ).rejects.toBeDefined();
  },
  snapshotList: async (f) => {
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.listSnapshot));
    await expect(
      core.snapshotList(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        {
          forumId: '00000000-0000-4000-8000-000000000001',
          listDate: '2026-11-02',
          listType: 'daily',
          rows: [],
        },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.listSnapshot))).toEqual(
      before,
    );
  },
  getListDiffs: async (f) => {
    await expect(
      core.getListDiffs(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { date: '2026-11-02' },
      ),
    ).rejects.toBeDefined();
  },
  proposeCourtDayNextDate: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const { proceedingId } = await aListing(f);
    await expectGraphDenied(f, (db, workspaceId) =>
      core.proposeCourtDayNextDate(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { proceedingId, date: '2027-01-04', provenance: PROBE_PROVENANCE },
      ),
    );
    expect(events).toEqual([]);
  },
  listConflictCards: async (f) => {
    const { deps } = graphDeps(f.tx);
    await expectGraphDenied(f, (db, workspaceId) =>
      core.listConflictCards(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        {
          matterId: '00000000-0000-4000-8000-000000000001',
        },
      ),
    );
  },
  // hearing outcome (#62): ub names A's workspace and A's hearing; each entry point is denied and the hearing is unchanged.
  getOutcomeProposal: async (f) => {
    const { hearingId } = await aHearing(f);
    await expect(
      core.getOutcomeProposal(
        { db: f.tx, events: { emit: () => undefined } },
        { userId: f.ub, workspaceId: f.a.id },
        { hearingId },
      ),
    ).rejects.toBeDefined();
  },
  confirmOutcome: async (f) => {
    const { hearingId } = await aHearing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.hearing));
    await expect(
      core.confirmOutcome(
        { db: f.tx, events: { emit: () => undefined } },
        { userId: f.ub, workspaceId: f.a.id },
        { hearingId, outcome: 'Adjourned', nextDate: { kind: 'none' } },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.hearing))).toEqual(before);
  },
  recordManualOutcome: async (f) => {
    const { hearingId } = await aHearing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.hearing));
    await expect(
      core.recordManualOutcome(
        { db: f.tx, events: { emit: () => undefined } },
        { userId: f.ub, workspaceId: f.a.id },
        { hearingId, outcome: 'Adjourned', nextDate: { kind: 'none' } },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.hearing))).toEqual(before);
  },
  // continuity (#71): B acting on A's matter or handover is denied; A's handovers and views are unchanged.
  generateHandover: async (f) => {
    await expectDenied(core.generateHandover({ db: f.tx }, asBInA(f), aContinuityMatter(f)));
    await expectDenied(core.generateHandover({ db: f.tx }, asBInB(f), aContinuityMatter(f)));
  },
  saveHandover: async (f) => {
    const before = await continuityRows(f);
    const input = { matterId: aContinuityMatter(f), recipientMemberId: PROBE_ID };
    await expectDenied(core.saveHandover({ db: f.tx }, asBInA(f), input));
    await expectDenied(core.saveHandover({ db: f.tx }, asBInB(f), input));
    expect(await continuityRows(f)).toEqual(before);
  },
  listHandovers: async (f) => {
    const input = { matterId: aContinuityMatter(f) };
    await expectDenied(core.listHandovers({ db: f.tx }, asBInA(f), input));
    await expectDenied(core.listHandovers({ db: f.tx }, asBInB(f), input));
  },
  acknowledgeHandover: async (f) => {
    const before = await continuityRows(f);
    const input = { handoverId: f.a.rows.handover_note?.id ?? '' };
    await expectDenied(core.acknowledgeHandover({ db: f.tx }, asBInA(f), input));
    await expectDenied(core.acknowledgeHandover({ db: f.tx }, asBInB(f), input));
    expect(await continuityRows(f)).toEqual(before);
  },
  generateHandoversForMember: async (f) => {
    const before = await continuityRows(f);
    const input = { fromMemberId: PROBE_ID, toMemberId: PROBE_ID };
    await expectDenied(core.generateHandoversForMember({ db: f.tx }, asBInA(f), input));
    expect(await continuityRows(f)).toEqual(before);
  },
  recordView: async (f) => {
    const before = await continuityRows(f);
    const input = { matterId: aContinuityMatter(f) };
    await expectDenied(core.recordView({ db: f.tx }, asBInA(f), input));
    await expectDenied(core.recordView({ db: f.tx }, asBInB(f), input));
    expect(await continuityRows(f)).toEqual(before);
  },
  whatChangedSince: async (f) => {
    await expectDenied(
      core.whatChangedSince({ db: f.tx }, asBInA(f), aContinuityMatter(f), new Date(0)),
    );
  },
  changesForViewer: async (f) => {
    const before = await continuityRows(f);
    await expectDenied(
      core.changesForViewer({ db: f.tx }, asBInA(f), { matterId: aContinuityMatter(f) }),
    );
    expect(await continuityRows(f)).toEqual(before);
  },
  // briefs (#60): B acting on A's listing is denied and A's brief state is unchanged.
  assembleBrief: async (f) => {
    const { listingId } = await aListing(f);
    await expect(
      core.assembleBrief({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, listingId),
    ).rejects.toBeDefined();
  },
  markPrepared: async (f) => {
    const { listingId } = await aListing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState));
    await expect(
      core.markPrepared({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, { listingId }),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState))).toEqual(
      before,
    );
  },
  unmarkPrepared: async (f) => {
    const { listingId } = await aListing(f);
    await expect(
      core.unmarkPrepared({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, { listingId }),
    ).rejects.toBeDefined();
  },
  setCarryItem: async (f) => {
    const { listingId } = await aListing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState));
    await expect(
      core.setCarryItem(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { listingId, action: 'add', label: 'Vakalatnama' },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState))).toEqual(
      before,
    );
  },
  setBriefNote: async (f) => {
    const { listingId } = await aListing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState));
    await expect(
      core.setBriefNote(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { listingId, note: 'B was here' },
      ),
    ).rejects.toBeDefined();
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState))).toEqual(
      before,
    );
  },
  // delegation (#63): B acting on A's listing or appearances is denied and A's appearances are unchanged.
  assignAppearance: async (f) => {
    const { listingId } = await aListing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance));
    const input = { listingId, memberId: PROBE_ID, capacity: 'arguing' } as const;
    await expectDenied(
      core.assignAppearance({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, input),
    );
    await expectDenied(
      f.asB((s) => core.assignAppearance({ db: s }, { userId: f.ub, workspaceId: f.a.id }, input)),
    );
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance))).toEqual(
      before,
    );
  },
  reassignAppearance: async (f) => {
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance));
    await expectDenied(
      core.reassignAppearance(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { appearanceId: PROBE_ID, toMemberId: PROBE_ID },
      ),
    );
    await expectDenied(
      core.reassignAppearance(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { fromMemberId: PROBE_ID, toMemberId: PROBE_ID },
      ),
    );
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance))).toEqual(
      before,
    );
  },
  unassign: async (f) => {
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance));
    await expectDenied(
      core.unassign(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { appearanceId: PROBE_ID },
      ),
    );
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.appearance))).toEqual(
      before,
    );
  },
  suggestAssignments: async (f) => {
    await expectDenied(
      core.suggestAssignments(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { date: '2026-11-02' },
      ),
    );
  },
  myAppearances: async (f) => {
    await expectDenied(
      core.myAppearances(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { date: '2026-11-02' },
      ),
    );
  },
  chamberOutcomesLive: async (f) => {
    await expectDenied(
      core.chamberOutcomesLive(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { date: '2026-11-02' },
      ),
    );
  },
  refreshBrief: async (f) => {
    // The system refresh runs in the workspace it names: A's listing id in B's scope is not found
    // (or refreshes nothing), and A's brief state is unchanged.
    const { listingId } = await aListing(f);
    const before = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState));
    await core
      .refreshBrief({ db: f.tx }, { workspaceId: f.b.id, listingId })
      .catch(() => undefined);
    expect(await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.briefState))).toEqual(
      before,
    );
  },
  getLiveHalls: async (f) => {
    // getLiveHalls is a per-member read model, not a write: a user with no seat in the workspace
    // they name gets nothing back (the listing query is scoped to the workspace and to matters the
    // actor owns), not a thrown error. So the property is "no row of A's reaches ub", and it is only
    // meaningful against real data: seed a listing of A's owner on a board forum, listed today, with a
    // board observation, and prove ua sees it before asserting ub does not.
    const deps = { flagEnabled: () => Promise.resolve(true) };
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const seeded = await inWorkspace(f.tx, f.a.id, async (s) => {
      const [owner] = await s
        .select({ id: schema.member.id })
        .from(schema.member)
        .where(and(eq(schema.member.organizationId, f.a.id), eq(schema.member.userId, f.ua)));
      const [fo] = await s
        .insert(schema.forum)
        .values({
          workspaceId: f.a.id,
          code: `in.ka.karnataka-hc.xt-${randomUUID().slice(0, 8)}`,
          court: 'Seed High Court',
          jurisdictionKind: 'high_court',
        })
        .returning({ id: schema.forum.id });
      const [hall] = await s
        .insert(schema.courtHall)
        .values({ workspaceId: f.a.id, forumId: fo?.id ?? '', hallNo: 'xt-live-hall' })
        .returning({ id: schema.courtHall.id });
      const [m] = await s
        .insert(schema.matter)
        .values({
          workspaceId: f.a.id,
          title: 'XT live hall',
          practiceArea: 'civil',
          ownerMemberId: owner?.id,
        })
        .returning({ id: schema.matter.id });
      const [p] = await s
        .insert(schema.proceeding)
        .values({
          workspaceId: f.a.id,
          matterId: m?.id ?? '',
          forumId: fo?.id ?? '',
          caseTypeCode: 'WP',
          caseTypeRaw: 'W.P.',
          filingNo: `F-live-${randomUUID().slice(0, 8)}`,
          sourceType: 'manual',
        })
        .returning({ id: schema.proceeding.id });
      await s.insert(schema.listing).values({
        workspaceId: f.a.id,
        proceedingId: p?.id ?? '',
        hallId: hall?.id,
        listDate: today,
        itemNo: '9',
        listType: 'daily',
        stageRaw: 'FOR ADMISSION',
        canonical: true,
        sourceType: 'manual',
      });
      return { matterId: m?.id ?? '' };
    });
    await f.tx.insert(schema.boardObservation).values({
      sourceId: 'in.ka.karnataka-hc.bengaluru:display_board',
      hallNo: 'xt-live-hall',
      itemNo: '5',
      status: 'sitting',
    });

    // Control: A's owner, in A, sees the seeded item (so the empty answers below are not vacuous).
    const own = await core.getLiveHalls(
      { ...deps, db: f.tx },
      { workspaceId: f.a.id, userId: f.ua },
    );
    expect(own.flatMap((h) => h.items.map((i) => i.matterId))).toContain(seeded.matterId);

    // ub naming A's workspace, with and without B's scope: nothing of A's comes back.
    const asA = { workspaceId: f.a.id, userId: f.ub };
    expect(await core.getLiveHalls({ ...deps, db: f.tx }, asA)).toEqual([]);
    await expect(f.asB((s) => core.getLiveHalls({ ...deps, db: s }, asA))).rejects.toBeInstanceOf(
      TenancyError,
    );
    // ub in B (their own workspace) sees none of A's halls or matters either.
    const inB = await f.asB((s) =>
      core.getLiveHalls({ ...deps, db: s }, { workspaceId: f.b.id, userId: f.ub }),
    );
    expect(JSON.stringify(inB)).not.toContain(seeded.matterId);
    expect(inB.map((h) => h.hallNo)).not.toContain('xt-live-hall');
  },
  getBenchCard: async (f) => {
    // The card is a flagged per-workspace read: seed a bench and a listing in A, prove A's member
    // sees the bench (control), and that ub naming A, or reading from B, gets nothing of A's.
    const deps = { flagEnabled: () => Promise.resolve(true) };
    const seeded = await inWorkspace(f.tx, f.a.id, async (s) => {
      const [fo] = await s
        .insert(schema.forum)
        .values({
          workspaceId: f.a.id,
          code: `in.ka.karnataka-hc.xt-${randomUUID().slice(0, 8)}`,
          court: 'Seed High Court',
          jurisdictionKind: 'high_court',
        })
        .returning({ id: schema.forum.id });
      const [b] = await s
        .insert(schema.bench)
        .values({
          workspaceId: f.a.id,
          forumId: fo?.id ?? '',
          judges: ['XT BENCH JUDGE'],
          benchKind: 'single',
        })
        .returning({ id: schema.bench.id });
      const [m] = await s
        .insert(schema.matter)
        .values({ workspaceId: f.a.id, title: 'XT bench card', practiceArea: 'civil' })
        .returning({ id: schema.matter.id });
      const [p] = await s
        .insert(schema.proceeding)
        .values({
          workspaceId: f.a.id,
          matterId: m?.id ?? '',
          forumId: fo?.id ?? '',
          caseTypeCode: 'WP',
          caseTypeRaw: 'W.P.',
          filingNo: `F-bench-${randomUUID().slice(0, 8)}`,
          sourceType: 'manual',
        })
        .returning({ id: schema.proceeding.id });
      await s.insert(schema.listing).values({
        workspaceId: f.a.id,
        proceedingId: p?.id ?? '',
        benchId: b?.id,
        listDate: '2026-01-05',
        itemNo: '1',
        listType: 'daily',
        stageRaw: 'FOR ADMISSION',
        canonical: true,
        sourceType: 'manual',
      });
      return { matterId: m?.id ?? '' };
    });
    const own = await core.getBenchCard(
      { ...deps, db: f.tx },
      { workspaceId: f.a.id, userId: f.ua },
      seeded.matterId,
    );
    expect(own?.sat).toEqual(['XT BENCH JUDGE']);

    const asA = { workspaceId: f.a.id, userId: f.ub };
    await expect(
      f.asB((s) => core.getBenchCard({ ...deps, db: s }, asA, seeded.matterId)),
    ).rejects.toBeInstanceOf(TenancyError);
    const inB = await f.asB((s) =>
      core.getBenchCard({ ...deps, db: s }, { workspaceId: f.b.id, userId: f.ub }, seeded.matterId),
    );
    expect(inB).toBeNull();
    // A's card is unchanged.
    expect(
      await core.getBenchCard(
        { ...deps, db: f.tx },
        { workspaceId: f.a.id, userId: f.ua },
        seeded.matterId,
      ),
    ).toEqual(own);
  },
  // Matter graph (#362): A's matter, proceeding and document ids, as ub.
  createMatter: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const before = await aGraph(f);
    const ub = (workspaceId: string) => ({ userId: f.ub, workspaceId });
    await expectDenied(core.createMatter(deps, ub(f.a.id), { title: 'Probe' }));
    await expectDenied(
      f.asB((s) => core.createMatter({ ...deps, db: s }, ub(f.a.id), { title: 'Probe' })),
    );
    // A's owner member cannot own a matter of B.
    const aOwner = f.a.rows.member?.memberId ?? '';
    await expect(
      core.createMatter(deps, ub(f.b.id), { title: 'Probe', ownerMemberId: aOwner }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await aGraph(f)).toEqual(before);
    expect(events).toEqual([]);
  },
  updateMatter: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.updateMatter(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { matterId, patch: { title: 'Probe' } },
      ),
    );
    expect(events).toEqual([]);
  },
  archiveMatter: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.archiveMatter({ ...deps, db }, { userId: f.ub, workspaceId }, { matterId }),
    );
    expect(events).toEqual([]);
  },
  listMatters: async (f) => {
    const { deps } = graphDeps(f.tx);
    await expectDenied(core.listMatters(deps, { userId: f.ub, workspaceId: f.a.id }));
    await expectDenied(
      f.asB((s) => core.listMatters({ ...deps, db: s }, { userId: f.ub, workspaceId: f.a.id })),
    );
    const own = await core.listMatters(deps, { userId: f.ub, workspaceId: f.b.id }, { limit: 100 });
    const aMatters = (await aGraph(f)).matters.map((m) => m.id);
    expect(own.items.length).toBeGreaterThan(0);
    expect(own.items.map((m) => m.id).filter((id) => aMatters.includes(id))).toEqual([]);
    expect(own.items.every((m) => m.workspaceId === f.b.id)).toBe(true);
  },
  createProceeding: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const aForum = f.a.rows.forum?.forumId ?? '';
    const bMatter = f.b.rows.matter?.matterId ?? '';
    const bForum = f.b.rows.forum?.forumId ?? '';
    const input = (matterId: string, forumId: string) => ({
      matterId,
      forumId,
      caseType: 'W.P.',
      provenance: PROBE_PROVENANCE,
    });
    await expectGraphDenied(f, (db, workspaceId) =>
      core.createProceeding(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        input(aMatter, workspaceId === f.a.id ? aForum : bForum),
      ),
    );
    // B's own matter before A's workspace forum: the forum does not exist for B.
    await expectDenied(
      core.createProceeding(deps, { userId: f.ub, workspaceId: f.b.id }, input(bMatter, aForum)),
    );
    expect(events).toEqual([]);
  },
  updateIdentifiers: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const proceedingId = f.a.rows.proceeding?.proceedingId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.updateIdentifiers(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { proceedingId, number: '1', year: 2026 },
      ),
    );
    expect(events).toEqual([]);
  },
  linkProceedings: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aFrom = f.a.rows.proceeding?.proceedingId ?? '';
    const aTo = f.a.rows.proceeding_link?.childId ?? '';
    const bProceeding = f.b.rows.proceeding?.proceedingId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.linkProceedings(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        {
          fromProceedingId: aFrom,
          toProceedingId: aTo,
          kind: 'connected',
          provenance: PROBE_PROVENANCE,
        },
      ),
    );
    // One end in B and one in A: the typed cross-workspace error, and nothing is linked in B.
    const bLinks = () => inWorkspace(f.tx, f.b.id, (s) => s.select().from(schema.proceedingLink));
    const bBefore = await bLinks();
    for (const [from, to] of [
      [bProceeding, aFrom],
      [aFrom, bProceeding],
    ] as const) {
      await expect(
        core.linkProceedings(
          deps,
          { userId: f.ub, workspaceId: f.b.id },
          {
            fromProceedingId: from,
            toProceedingId: to,
            kind: 'connected',
            provenance: PROBE_PROVENANCE,
          },
        ),
      ).rejects.toBeInstanceOf(core.CrossWorkspaceError);
    }
    expect(await bLinks()).toEqual(bBefore);
    expect(events).toEqual([]);
  },
  transitionProceeding: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    const bProceeding = f.b.rows.proceeding?.proceedingId ?? '';
    // A legal transition for A's filed proceeding: only the workspace boundary can refuse it.
    await expectGraphDenied(f, (db, workspaceId) =>
      core.transitionProceeding(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { proceedingId: aProceeding, to: 'sr_fr' },
      ),
    );
    expect(events).toEqual([]);
    // ub moves B's own proceeding; A's graph, history included, is unchanged.
    const before = await aGraph(f);
    const { stateChange } = await core.transitionProceeding(
      deps,
      { userId: f.ub, workspaceId: f.b.id },
      { proceedingId: bProceeding, to: 'sr_fr' },
    );
    expect(stateChange.workspaceId).toBe(f.b.id);
    expect(await aGraph(f)).toEqual(before);
  },
  findDuplicateProceedings: async (f) => {
    const { deps } = graphDeps(f.tx);
    const proceedingId = f.a.rows.proceeding?.proceedingId ?? '';
    const cnr = 'TNMH010012342026';
    await inWorkspace(f.tx, f.a.id, (s) =>
      s.update(schema.proceeding).set({ cnr }).where(eq(schema.proceeding.id, proceedingId)),
    );
    const input = { identity: { cnr } };
    await expectDenied(
      core.findDuplicateProceedings(deps, { userId: f.ub, workspaceId: f.a.id }, input),
    );
    await expectDenied(
      f.asB((s) =>
        core.findDuplicateProceedings(
          { ...deps, db: s },
          { userId: f.ub, workspaceId: f.a.id },
          input,
        ),
      ),
    );
    expect(
      await core.findDuplicateProceedings(deps, { userId: f.ub, workspaceId: f.b.id }, input),
    ).toEqual([]);
    // A's owner does find it: the probe itself is sound.
    const own = await core.findDuplicateProceedings(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      input,
    );
    expect(own.map((p) => p.id)).toEqual([proceedingId]);
  },
  createDocument: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.createDocument(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        {
          matterId,
          kind: 'other',
          storageKey: `ws/${workspaceId}/document/${randomUUID()}`,
          sha256: 'a'.repeat(64),
        },
      ),
    );
    expect(events).toEqual([]);
  },
  // Next date (#364): A's seeded canonical listing and its proceeding.
  proposeNextDate: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const { proceedingId } = await aListing(f);
    await expectGraphDenied(f, (db, workspaceId) =>
      core.proposeNextDate(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { proceedingId, date: '2027-01-04', provenance: PROBE_PROVENANCE },
      ),
    );
    expect(events).toEqual([]);
  },
  confirmNextDate: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const { listingId } = await aListing(f);
    await expectGraphDenied(f, (db, workspaceId) =>
      core.confirmNextDate(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { listingId, allowPast: true },
      ),
    );
    expect(events).toEqual([]);
  },
  getCanonicalNextDate: async (f) => {
    const { deps } = graphDeps(f.tx);
    const { listingId, proceedingId } = await aListing(f);
    await expectGraphDenied(f, (db, workspaceId) =>
      core.getCanonicalNextDate({ ...deps, db }, { userId: f.ub, workspaceId }, { proceedingId }),
    );
    // A's owner does read it: the probe itself is sound.
    const own = await core.getCanonicalNextDate(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { proceedingId },
    );
    expect(own?.id).toBe(listingId);
  },
  getMatterTimeline: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.getMatterTimeline({ ...deps, db }, { userId: f.ub, workspaceId }, { matterId }),
    );
    // A's owner does read it: the probe itself is sound.
    const own = await core.getMatterTimeline(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { matterId },
    );
    expect(Array.isArray(own)).toBe(true);
    expect(events).toEqual([]);
  },
  getMatterGraph: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.getMatterGraph({ ...deps, db }, { userId: f.ub, workspaceId }, { matterId }),
    );
    // A's owner does read it: the probe itself is sound.
    const own = await core.getMatterGraph(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { matterId },
    );
    expect(Array.isArray(own.nodes)).toBe(true);
    expect(events).toEqual([]);
  },
  getTimelineAnchors: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    const anchorIds = [f.a.rows.anchor?.anchorId ?? randomUUID()];
    await expectGraphDenied(f, (db, workspaceId) =>
      core.getTimelineAnchors(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { matterId, anchorIds },
      ),
    );
    // A's owner may call it: the probe itself is sound, and an anchor of another matter is absent.
    const own = await core.getTimelineAnchors(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { matterId, anchorIds: [randomUUID()] },
    );
    expect(own).toEqual([]);
    expect(events).toEqual([]);
  },
  // Matter read models and people (#386): A's matter from B, or ub claiming A, is NOT_FOUND; a
  // search from B finds none of A's matters, even by A's title; A's persons are never reached.
  searchMatters: async (f) => {
    const { deps } = graphDeps(f.tx);
    const [aMatter] = (await aGraph(f)).matters;
    const q = aMatter?.title ?? 'probe';
    await expectDenied(core.searchMatters(deps, { userId: f.ub, workspaceId: f.a.id }, { q }));
    await expectDenied(
      f.asB((s) => core.searchMatters({ ...deps, db: s }, { userId: f.ub, workspaceId: f.a.id })),
    );
    const aIds = (await aGraph(f)).matters.map((m) => m.id);
    for (const input of [{}, { q }, { q: 'W.P. 1/2026' }]) {
      const own = await core.searchMatters(deps, { userId: f.ub, workspaceId: f.b.id }, input);
      expect(own.items.filter((m) => aIds.includes(m.id))).toEqual([]);
    }
    const all = await core.searchMatters(deps, { userId: f.ub, workspaceId: f.b.id });
    expect(all.items.length).toBeGreaterThan(0);
  },
  ...Object.fromEntries(
    (
      [
        'getMatterOverview',
        'listMatterProceedingsTree',
        'listMatterPeople',
        'listMatterDocuments',
      ] as const
    ).map((name): [string, Case] => [
      name,
      async (f) => {
        const { deps, events } = graphDeps(f.tx);
        for (const matterId of [f.a.rows.matter?.matterId ?? '', await aProceedingMatter(f)]) {
          await expectGraphDenied(f, (db, workspaceId) =>
            core[name]({ ...deps, db }, { userId: f.ub, workspaceId }, { matterId }),
          );
          // A's owner does read it: the probe itself is sound.
          await core[name](deps, { userId: f.ua, workspaceId: f.a.id }, { matterId });
        }
        expect(events).toEqual([]);
      },
    ]),
  ),
  upsertPerson: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const personId = f.a.rows.person?.personId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.upsertPerson(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { personId, name: 'Probe (fictional)', kind: 'client', contact: { phone: '0' } },
      ),
    );
    await expectDenied(
      core.upsertPerson(deps, { userId: f.ub, workspaceId: f.a.id }, { name: 'P', kind: 'party' }),
    );
    expect(events).toEqual([]);
  },
  setRoleEdge: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aPerson = f.a.rows.person?.personId ?? '';
    const bPerson = f.b.rows.person?.personId ?? '';
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const bMatter = f.b.rows.matter?.matterId ?? '';
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    for (const input of [
      { fromPersonId: aPerson, matterId: aMatter },
      { fromPersonId: aPerson, proceedingId: aProceeding },
      { fromPersonId: aPerson, toPersonId: f.a.rows.role_edge?.partyId ?? '' },
    ]) {
      await expectGraphDenied(f, (db, workspaceId) =>
        core.setRoleEdge(
          { ...deps, db },
          { userId: f.ub, workspaceId },
          { kind: 'opposes', ...input },
        ),
      );
    }
    // One id of each workspace, as ub in B: NOT_FOUND, and B is unchanged.
    const bBefore = await aGraph(f, f.b.id);
    for (const input of [
      { fromPersonId: aPerson, matterId: bMatter },
      { fromPersonId: bPerson, matterId: aMatter },
      { fromPersonId: bPerson, proceedingId: aProceeding },
      { fromPersonId: bPerson, toPersonId: aPerson },
    ]) {
      await expectDenied(
        core.setRoleEdge(
          deps,
          { userId: f.ub, workspaceId: f.b.id },
          { kind: 'opposes', ...input },
        ),
      );
    }
    expect(await aGraph(f, f.b.id)).toEqual(bBefore);
    expect(events).toEqual([]);
  },
  // people (#82): B reading, changing, linking or archiving A's contacts is denied (NOT_FOUND) and
  // A's contacts, their activity and role edges are unchanged; B's own list never holds A's rows
  listContacts: async (f) => {
    const { deps } = peopleDeps(f.tx);
    const aId = f.a.rows.client_contact?.id ?? '';
    const bId = f.b.rows.client_contact?.id ?? '';
    const before = await aContacts(f);
    const call = (db: Database | Transaction, workspaceId: string) =>
      core.listContacts({ ...deps, db }, { userId: f.ub, workspaceId });
    // ub claiming A, with no scope and from B's scope. (ub in B itself is a member there: below.)
    await expectDenied(call(f.tx, f.a.id));
    await expectDenied(f.asB((s) => call(s, f.a.id)));
    expect(await aContacts(f)).toEqual(before);
    // A's owner does read it: the probe itself is sound.
    const own = await core.listContacts(deps, { userId: f.ua, workspaceId: f.a.id });
    expect(own.map((c) => c.id)).toContain(aId);
    for (const input of [
      {},
      { includeArchived: true },
      { personId: f.a.rows.client_contact?.personId },
    ]) {
      const asB = await core.listContacts(deps, { userId: f.ub, workspaceId: f.b.id }, input);
      expect(asB.map((c) => c.id)).not.toContain(aId);
    }
    const all = await core.listContacts(deps, { userId: f.ub, workspaceId: f.b.id });
    expect(all.map((c) => c.id)).toContain(bId);
  },
  getContactDetail: async (f) => {
    const { deps } = peopleDeps(f.tx);
    const contactId = f.a.rows.client_contact?.id ?? '';
    await expectContactsDenied(f, (db, workspaceId) =>
      core.getContactDetail({ ...deps, db }, { userId: f.ub, workspaceId }, { contactId }),
    );
    // B's own owner finds nothing of A's contact; A's owner reads it: the probe itself is sound.
    await expectDenied(
      core.getContactDetail(deps, { userId: f.ub, workspaceId: f.b.id }, { contactId }),
    );
    const own = await core.getContactDetail(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { contactId },
    );
    expect(own.contact.id).toBe(contactId);
  },
  createContact: async (f) => {
    const { deps, events, graphEvents } = peopleDeps(f.tx);
    const aPerson = await clientPersonOf(f, f.a.id);
    const bPerson = await clientPersonOf(f, f.b.id);
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const input = { personId: aPerson, kind: 'accounts' as const, phone: '+919876543299' };
    await expectContactsDenied(f, (db, workspaceId) =>
      core.createContact({ ...deps, db }, { userId: f.ub, workspaceId }, input),
    );
    await expectContactsDenied(f, (db, workspaceId) =>
      core.createContact(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { ...input, matterId: aMatter },
      ),
    );
    // B's own owner cannot attach a contact to A's client or A's matter either.
    const bBefore = await aContacts(f, f.b.id);
    await expectDenied(core.createContact(deps, { userId: f.ub, workspaceId: f.b.id }, input));
    await expectDenied(
      core.createContact(
        deps,
        { userId: f.ub, workspaceId: f.b.id },
        { ...input, personId: bPerson, matterId: aMatter },
      ),
    );
    expect(await aContacts(f, f.b.id)).toEqual(bBefore);
    expect(events).toEqual([]);
    expect(graphEvents).toEqual([]);
    // A's owner can: the probe itself is sound.
    await core.createContact(deps, { userId: f.ua, workspaceId: f.a.id }, input);
  },
  updateContact: async (f) => {
    const { deps, events } = peopleDeps(f.tx);
    const contactId = f.a.rows.client_contact?.id ?? '';
    for (const input of [
      { phone: '+919876543298' },
      { email: 'probe@example.test' },
      { languagePref: 'ta' as const },
    ]) {
      await expectContactsDenied(f, (db, workspaceId) =>
        core.updateContact({ ...deps, db }, { userId: f.ub, workspaceId }, { contactId, ...input }),
      );
    }
    expect(events).toEqual([]);
    // A's owner can: the probe itself is sound.
    await core.updateContact(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { contactId, languagePref: 'ta' },
    );
  },
  undoContactChange: async (f) => {
    const { deps } = peopleDeps(f.tx);
    const contactId = f.a.rows.client_contact?.id ?? '';
    const ownerA = { userId: f.ua, workspaceId: f.a.id };
    await core.updateContact(deps, ownerA, { contactId, phone: '+919876543297' });
    const [act] = (await aContacts(f)).activities;
    if (!act) throw new Error('the phone change recorded no activity');
    await expectContactsDenied(f, (db, workspaceId) =>
      core.undoContactChange(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { activityId: act.id },
      ),
    );
    // A's owner can: the probe itself is sound.
    const undone = await core.undoContactChange(deps, ownerA, { activityId: act.id });
    expect(undone.phone).toBe('+919876543210');
  },
  linkToMatter: async (f) => {
    const { deps, graphEvents } = peopleDeps(f.tx);
    const aContact = f.a.rows.client_contact?.id ?? '';
    const bContact = f.b.rows.client_contact?.id ?? '';
    const aMatter = f.a.rows.matter?.matterId ?? '';
    await expectContactsDenied(f, (db, workspaceId) =>
      core.linkToMatter(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { contactId: aContact, matterId: aMatter },
      ),
    );
    // One id of each workspace, as ub in B: NOT_FOUND, and neither side gains a role edge.
    const before = [await aContacts(f), await aContacts(f, f.b.id)];
    for (const input of [
      { contactId: aContact, matterId: f.b.rows.matter?.matterId ?? '' },
      { contactId: bContact, matterId: aMatter },
    ]) {
      await expectDenied(core.linkToMatter(deps, { userId: f.ub, workspaceId: f.b.id }, input));
    }
    expect([await aContacts(f), await aContacts(f, f.b.id)]).toEqual(before);
    expect(graphEvents).toEqual([]);
  },
  archiveContact: async (f) => {
    const { deps } = peopleDeps(f.tx);
    const contactId = f.a.rows.client_contact?.id ?? '';
    for (const purge of [false, true]) {
      await expectContactsDenied(f, (db, workspaceId) =>
        core.archiveContact({ ...deps, db }, { userId: f.ub, workspaceId }, { contactId, purge }),
      );
    }
    // A's owner can: the probe itself is sound.
    const row = await core.archiveContact(
      deps,
      { userId: f.ua, workspaceId: f.a.id },
      { contactId },
    );
    expect(row.archivedAt).not.toBeNull();
  },
  setSensitive: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const matterId = f.a.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.setSensitive(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { matterId, sensitive: true },
      ),
    );
    expect(events).toEqual([]);
  },
  // Merges and splits (#365): A's ids from B, or ub claiming A, are denied; one id of each workspace
  // is the typed cross-workspace error.
  mergeMatters: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const aOther = await aProceedingMatter(f);
    const bMatter = f.b.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.mergeMatters(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { intoMatterId: aMatter, fromMatterId: aOther },
      ),
    );
    const asB = { userId: f.ub, workspaceId: f.b.id };
    await expectCrossWorkspace(f, () =>
      core.mergeMatters(deps, asB, { intoMatterId: bMatter, fromMatterId: aMatter }),
    );
    await expectCrossWorkspace(f, () =>
      core.mergeMatters(deps, asB, { intoMatterId: aMatter, fromMatterId: bMatter }),
    );
    expect(events).toEqual([]);
  },
  undoMerge: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const aOther = await aProceedingMatter(f);
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    const payload = {
      op: 'matter.merge' as const,
      version: 1 as const,
      before: {
        intoMatterId: aMatter,
        fromMatterId: aOther,
        fromMatter: { mergedIntoMatterId: null, updatedAt: AT },
        rows: {
          proceeding: [{ id: aProceeding, updatedAt: AT }],
          document: [],
          roleEdge: [],
          obligation: [],
          task: [],
          mergedMatter: [],
        },
        links: [],
      },
      after: { intoMatterId: aMatter },
    };
    await expectGraphDenied(f, (db, workspaceId) =>
      core.undoMerge({ ...deps, db }, { userId: f.ub, workspaceId }, { payload }),
    );
    expect(events).toEqual([]);
  },
  splitMatter: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aOther = await aProceedingMatter(f);
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    const bMatter = f.b.rows.matter?.matterId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.splitMatter(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { matterId: aOther, proceedingIds: [aProceeding], newTitle: 'Probe' },
      ),
    );
    await expectCrossWorkspace(f, () =>
      core.splitMatter(
        deps,
        { userId: f.ub, workspaceId: f.b.id },
        { matterId: bMatter, proceedingIds: [aProceeding], newTitle: 'Probe' },
      ),
    );
    expect(events).toEqual([]);
  },
  undoSplit: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aMatter = f.a.rows.matter?.matterId ?? '';
    const aOther = await aProceedingMatter(f);
    const aProceeding = f.a.rows.proceeding?.proceedingId ?? '';
    const payload = {
      op: 'matter.split' as const,
      version: 1 as const,
      before: {
        matterId: aOther,
        rows: { ...none, proceeding: [{ id: aProceeding, updatedAt: AT }] },
      },
      after: { newMatterId: aMatter },
    };
    await expectGraphDenied(f, (db, workspaceId) =>
      core.undoSplit({ ...deps, db }, { userId: f.ub, workspaceId }, { payload }),
    );
    expect(events).toEqual([]);
  },
  mergeProceedings: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aParent = f.a.rows.proceeding_link?.parentId ?? '';
    const aChild = f.a.rows.proceeding_link?.childId ?? '';
    const bProceeding = f.b.rows.proceeding?.proceedingId ?? '';
    await expectGraphDenied(f, (db, workspaceId) =>
      core.mergeProceedings(
        { ...deps, db },
        { userId: f.ub, workspaceId },
        { intoProceedingId: aParent, fromProceedingId: aChild },
      ),
    );
    for (const [intoProceedingId, fromProceedingId] of [
      [bProceeding, aParent],
      [aParent, bProceeding],
    ] as const) {
      await expectCrossWorkspace(f, () =>
        core.mergeProceedings(
          deps,
          { userId: f.ub, workspaceId: f.b.id },
          { intoProceedingId, fromProceedingId },
        ),
      );
    }
    expect(events).toEqual([]);
  },
  undoMergeProceedings: async (f) => {
    const { deps, events } = graphDeps(f.tx);
    const aParent = f.a.rows.proceeding_link?.parentId ?? '';
    const aChild = f.a.rows.proceeding_link?.childId ?? '';
    const aOther = await aProceedingMatter(f);
    const rows = {
      listing: [],
      order: [],
      obligation: [],
      task: [],
      roleEdge: [],
      stateChange: [],
      child: [],
      link: [],
    };
    const payload = {
      op: 'proceeding.merge' as const,
      version: 1 as const,
      before: {
        intoProceedingId: aParent,
        fromProceedingId: aChild,
        into: { id: aParent },
        from: { id: aChild, matter_id: aOther },
        rows,
        demotedListing: null,
        deletedLinks: [],
      },
      after: { intoProceedingId: aParent, identifierSources: {} },
    };
    await expectGraphDenied(f, (db, workspaceId) =>
      core.undoMergeProceedings({ ...deps, db }, { userId: f.ub, workspaceId }, { payload }),
    );
    expect(events).toEqual([]);
  },
  enqueueNotificationDelivery: async (f) => {
    // enqueueNotificationDelivery sends the payload as given; the handler is scoped to it.
    const { seen } = await runProbe(f, f.a.id);
    expect(seen[0]).toEqual([f.a.id]);
    expect(seen[0]).not.toContain(f.b.id);
  },
  // Support sessions (#308): ub owns B and is not staff; A's seed session was requested by ua.
  requestSession: async (f) => {
    const before = await aSupportSessions(f);
    const input = { workspaceId: f.a.id, reason: 'Probe' };
    await expectDenied(
      core.requestSession({ db: f.tx, staffUserId: f.ub, enqueueDelivery }, input),
    );
    await expectDenied(
      f.asB((s) => core.requestSession({ db: s, staffUserId: f.ub, enqueueDelivery }, input)),
    );
    expect(await aSupportSessions(f)).toEqual(before);
  },
  // Member help (#94): B's owner names A's workspace; A's support sessions and help state stay.
  requestMemberSupport: async (f) => {
    const before = await aSupportSessions(f);
    await expectDenied(
      core.requestMemberSupport(
        { db: f.tx, userId: f.ub, workspaceId: f.a.id },
        { reason: 'Probe', minutes: 30 },
      ),
    );
    expect(await aSupportSessions(f)).toEqual(before);
  },
  dismissCoachmark: async (f) => {
    const before = await aHelpState(f);
    const input = { key: 'coachmark.probe' };
    await expectDenied(core.dismissCoachmark(f.tx, { userId: f.ub, workspaceId: f.a.id }, input));
    expect(await aHelpState(f)).toEqual(before);
  },
  listDismissedCoachmarks: async (f) => {
    await expectDenied(core.listDismissedCoachmarks(f.tx, { userId: f.ub, workspaceId: f.a.id }));
    // B's own list holds B's keys only, never A's seeded one.
    expect(await core.listDismissedCoachmarks(f.tx, { userId: f.ub, workspaceId: f.b.id })).toEqual(
      ['coachmark.today'],
    );
  },
  grantSession: async (f) => {
    const before = await aSupportSessions(f);
    const sessionId = f.a.rows.support_session?.id ?? '';
    await expectDenied(
      core.grantSession({ db: f.tx, userId: f.ub, workspaceId: f.a.id }, { sessionId }),
    );
    // As B's owner, A's session does not exist in B.
    await expectDenied(
      core.grantSession({ db: f.tx, userId: f.ub, workspaceId: f.b.id }, { sessionId }),
    );
    expect(await aSupportSessions(f)).toEqual(before);
  },
  denySession: async (f) => {
    const before = await aSupportSessions(f);
    const sessionId = f.a.rows.support_session?.id ?? '';
    await expectDenied(
      core.denySession({ db: f.tx, userId: f.ub, workspaceId: f.a.id }, { sessionId }),
    );
    await expectDenied(
      core.denySession({ db: f.tx, userId: f.ub, workspaceId: f.b.id }, { sessionId }),
    );
    expect(await aSupportSessions(f)).toEqual(before);
  },
  revokeSession: async (f) => {
    const before = await aSupportSessions(f);
    const sessionId = f.a.rows.support_session?.id ?? '';
    await expectDenied(
      core.revokeSession({ db: f.tx, userId: f.ub, workspaceId: f.a.id }, { sessionId }),
    );
    await expectDenied(
      core.revokeSession({ db: f.tx, userId: f.ub, workspaceId: f.b.id }, { sessionId }),
    );
    expect(await aSupportSessions(f)).toEqual(before);
  },
  listSupportSessions: async (f) => {
    await expect(f.asB((s) => core.listSupportSessions(s, f.a.id))).rejects.toBeInstanceOf(
      TenancyError,
    );
    const own = await f.asB((s) => core.listSupportSessions(s, f.b.id));
    expect(own.filter((row) => row.workspaceId !== f.b.id)).toEqual([]);
  },
  activeSupportSession: async (f) => {
    await expect(f.asB((s) => core.activeSupportSession(s, f.a.id))).rejects.toBeInstanceOf(
      TenancyError,
    );
    expect(await f.asB((s) => core.activeSupportSession(s, f.b.id))).toBeNull();
  },
  assertActiveSupportSession: async (f) => {
    await expectDenied(core.assertActiveSupportSession(f.ub, f.a.id, { db: f.tx }));
  },
  withSupportSession: async (f) => {
    await expectDenied(core.withSupportSession({ db: f.tx, staffUserId: f.ub }, f.a.id));
  },
  // the staff console (#314): ub is not staff, so it lists nothing, opens none of A's sessions
  // and gets no view of A; A's sessions are unchanged.
  listStaffSupportSessions: async (f) => {
    const before = await aSupportSessions(f);
    expect(await core.listStaffSupportSessions(f.tx, f.ub)).toEqual([]);
    expect(await core.listStaffSupportSessions(f.tx, f.ua)).toEqual([]);
    expect(await aSupportSessions(f)).toEqual(before);
  },
  staffSupportSession: async (f) => {
    const sessionId = f.a.rows.support_session?.id ?? '';
    expect(await core.staffSupportSession(f.tx, f.ub, sessionId)).toBeNull();
    expect(await core.staffSupportSession(f.tx, f.ua, sessionId)).toBeNull();
  },
  readSupportWorkspaceView: async (f) => {
    const before = await aSupportSessions(f);
    await expectDenied(core.readSupportWorkspaceView({ db: f.tx, staffUserId: f.ub }, f.a.id));
    expect(await aSupportSessions(f)).toEqual(before);
  },
  isActiveStaff: async (f) => {
    expect(await core.isActiveStaff(f.tx, f.ub)).toBe(false);
    expect(await f.asB((s) => core.isActiveStaff(s, f.ub))).toBe(false);
  },
  staffMember: async (f) => {
    // ub is not staff; and staff_user is global, so B's scope reads A's user exactly as unscoped.
    expect(await core.staffMember(f.tx, f.ub)).toBeNull();
    const ua = await core.staffMember(f.tx, f.ua);
    expect(await f.asB((s) => core.staffMember(s, f.ua))).toEqual(ua);
  },
  countActiveStaff: async (f) => {
    // staff_user is global: B's scope sees the same count as the unscoped handle, no tenant rows.
    const all = await core.countActiveStaff(f.tx);
    expect(await f.asB((s) => core.countActiveStaff(s))).toBe(all);
  },
  staffWorkspaceSearch: async (f) => {
    // ub is not staff: the definer function refuses, by slug and by A's owner email alike.
    const before = await aWorkspaceRow(f);
    const [owner] = await f.tx
      .select({ email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.id, f.ua));
    await expectDenied(core.staffWorkspaceSearch(f.tx, f.ub, f.a.slug));
    await expectDenied(core.staffWorkspaceSearch(f.tx, f.ub, owner?.email ?? 'x@example.test'));
    expect(await aWorkspaceRow(f)).toEqual(before);
  },
  staffWorkspaceMetadata: async (f) => {
    const before = await aWorkspaceRow(f);
    await expectDenied(core.staffWorkspaceMetadata(f.tx, f.ub, f.a.id));
    await expectDenied(core.staffWorkspaceMetadata(f.tx, f.ub, 'not-a-uuid'));
    expect(await aWorkspaceRow(f)).toEqual(before);
  },
  staffWorkspaceUsage: async (f) => {
    // ub is not staff: the definer functions refuse, for A's id and a malformed one alike.
    await budgetA(f);
    const before = await aBudgetState(f);
    await expectDenied(core.staffWorkspaceUsage(f.tx, f.ub, f.a.id));
    await expectDenied(core.staffWorkspaceUsage(f.tx, f.ub, 'not-a-uuid'));
    expect(await aBudgetState(f)).toEqual(before);
  },
  staffBusinessSnapshot: async (f) => {
    // ub is not staff: the definer function refuses, for a malformed id as well; A is unchanged.
    const before = await aWorkspaceRow(f);
    await expectDenied(core.staffBusinessSnapshot(f.tx, f.ub));
    await expectDenied(core.staffBusinessSnapshot(f.tx, 'not-a-uuid'));
    expect(await aWorkspaceRow(f)).toEqual(before);
  },
  staffAuditEvents: async (f) => {
    const before = await aWorkspaceRow(f);
    await expectDenied(core.staffAuditEvents(f.tx, f.ub));
    await expectDenied(core.staffAuditEvents(f.tx, f.ua));
    expect(await aWorkspaceRow(f)).toEqual(before);
  },
  expireSupportSessions: async (f) => {
    const before = await aSupportSessions(f);
    await core.expireSupportSessions(f.tx);
    // A's pending request is not a grant, so the sweep leaves it alone.
    expect(await aSupportSessions(f)).toEqual(before);
  },
  endStaffSupportSessions: async (f) => {
    const before = await aSupportSessions(f);
    // Only ub's own request (B's seed row) ends; A's sessions, requested by ua, are untouched.
    expect(await core.endStaffSupportSessions(f.tx, f.ub)).toBe(1);
    expect(await aSupportSessions(f)).toEqual(before);
  },
  supportSessionExpire: async (f) => {
    const before = await aSupportSessions(f);
    const outcome = await core.runJob(
      core.supportSessionExpire,
      { id: randomUUID(), data: {}, retryCount: 0 },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
    expect(await aSupportSessions(f)).toEqual(before);
  },
  retentionSweep: async (f) => {
    const outcome = await core.runJob(
      core.retentionSweep,
      { id: randomUUID(), data: {}, retryCount: 0 },
      { db: f.tx as unknown as Database, logger },
    );
    expect(outcome).toEqual({ status: 'completed' });
    // Recent effects of both workspaces survive the cross-workspace purge.
    for (const t of [f.a, f.b]) {
      const rows = await inWorkspace(f.tx, t.id, (s) =>
        s
          .select({ id: schema.jobEffect.id })
          .from(schema.jobEffect)
          .where(
            and(
              eq(schema.jobEffect.workspaceId, t.id),
              eq(schema.jobEffect.id, t.rows.job_effect?.jobEffectId ?? ''),
            ),
          ),
      );
      expect(rows).toHaveLength(1);
    }
  },
  increment: async (f) => {
    // From inside B's scope, metering against A is a tenancy violation and writes nothing of A's.
    await core.increment({ db: f.tx, workspaceId: f.a.id }, 'ai.spend_paise', 5, {
      idempotencyKey: 'xt-usage-key',
    });
    const before = await aUsage(f);
    const error: unknown = await f
      .asB((s) =>
        core.increment({ db: s, workspaceId: f.a.id }, 'ai.spend_paise', 1, {
          idempotencyKey: 'xt-usage-other',
        }),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(TenancyError);
    expect(await aUsage(f)).toEqual(before);
    // B reusing A's idempotency key is B's own claim: applied for B, A unchanged.
    const asB = await core.increment({ db: f.tx, workspaceId: f.b.id }, 'ai.spend_paise', 2, {
      idempotencyKey: 'xt-usage-key',
    });
    expect(asB).toEqual({ applied: true, value: 2 });
    expect(await aUsage(f)).toEqual(before);
  },
  createApiKey: async (f) => {
    const before = await aApiKeys(f);
    const input = { workspaceId: f.a.id, name: 'xt', scopes: ['cases:read'] };
    await expectDenied(core.createApiKey(f.tx, { ...input, actorUserId: f.ub }));
    await expect(
      f.asB((s) => core.createApiKey(s, { ...input, actorUserId: f.ub })),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aApiKeys(f)).toEqual(before);
  },
  listApiKeys: async (f) => {
    await expectDenied(core.listApiKeys(f.tx, f.a.id, f.ub));
    await expect(f.asB((s) => core.listApiKeys(s, f.a.id, f.ub))).rejects.toBeInstanceOf(
      TenancyError,
    );
    expect(await f.asB((s) => core.listApiKeys(s, f.b.id, f.ub))).toHaveLength(1);
  },
  revokeApiKey: async (f) => {
    const before = await aApiKeys(f);
    const keyId = before[0]?.id ?? '';
    await expectDenied(core.revokeApiKey(f.tx, f.a.id, f.ub, keyId));
    await expect(f.asB((s) => core.revokeApiKey(s, f.a.id, f.ub, keyId))).rejects.toBeInstanceOf(
      TenancyError,
    );
    // B's own workspace with A's key id: not found, and A's key is untouched.
    await expect(f.asB((s) => core.revokeApiKey(s, f.b.id, f.ub, keyId))).rejects.toMatchObject({
      reason: 'NOT_FOUND',
    });
    expect(await aApiKeys(f)).toEqual(before);
  },
  authenticateApiKey: async (f) => {
    // A token resolves only to the workspace that issued it; a B-scoped caller learns nothing else.
    const { key, token } = await core.createApiKey(f.tx, {
      workspaceId: f.a.id,
      actorUserId: f.ua,
      name: 'xt',
      scopes: ['cases:read'],
    });
    const identity = await f.asB((s) => core.authenticateApiKey(s, token));
    expect(identity).toMatchObject({ id: key.id, workspaceId: f.a.id });
    expect(
      await f.asB((s) => core.authenticateApiKey(s, core.generateApiKeyToken().token)),
    ).toBeNull();
  },
  findApiKeyIssuer: async (f) => {
    expect(await f.asB((s) => core.findApiKeyIssuer(s, f.ua))).toMatchObject({ id: f.ua });
    expect(await f.asB((s) => core.findApiKeyIssuer(s, randomUUID()))).toBeNull();
  },
  apiKeyCallsThisPeriod: async (f) => {
    await expect(
      f.asB((s) =>
        core.apiKeyCallsThisPeriod({ db: s, workspaceId: f.a.id }, randomUUID(), new Date()),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
  },
  consumeApiCall: async (f) => {
    const identity = {
      id: randomUUID(),
      workspaceId: f.a.id,
      createdBy: f.ua,
      scopes: ['cases:read'],
      monthlyQuota: null,
      rateLimitPerMinute: 60,
    };
    const before = await aUsage(f);
    await expect(
      f.asB((s) => core.consumeApiCall({ db: s, workspaceId: f.a.id }, identity, randomUUID())),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aUsage(f)).toEqual(before);
  },
  createWebhookEndpoint: async (f) => {
    const before = await aWebhookEndpoints(f);
    const input = { workspaceId: f.a.id, url: 'https://hooks.example.com/xt' };
    await expectDenied(core.createWebhookEndpoint(f.tx, { ...input, actorUserId: f.ub }));
    await expect(
      f.asB((s) => core.createWebhookEndpoint(s, { ...input, actorUserId: f.ub })),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aWebhookEndpoints(f)).toEqual(before);
  },
  listWebhookEndpoints: async (f) => {
    await clearWebhooks(f);
    await core.createWebhookEndpoint(f.tx, {
      workspaceId: f.a.id,
      actorUserId: f.ua,
      url: 'https://hooks.example.com/a',
    });
    await expectDenied(core.listWebhookEndpoints(f.tx, f.a.id, f.ub));
    await expect(f.asB((s) => core.listWebhookEndpoints(s, f.a.id, f.ub))).rejects.toBeInstanceOf(
      TenancyError,
    );
    expect(await f.asB((s) => core.listWebhookEndpoints(s, f.b.id, f.ub))).toEqual([]);
  },
  deleteWebhookEndpoint: async (f) => {
    const { endpoint } = await core.createWebhookEndpoint(f.tx, {
      workspaceId: f.a.id,
      actorUserId: f.ua,
      url: 'https://hooks.example.com/a',
    });
    const before = await aWebhookEndpoints(f);
    await expectDenied(core.deleteWebhookEndpoint(f.tx, f.a.id, f.ub, endpoint.id));
    await expect(
      f.asB((s) => core.deleteWebhookEndpoint(s, f.a.id, f.ub, endpoint.id)),
    ).rejects.toBeInstanceOf(TenancyError);
    // B's own workspace with A's endpoint id: not found, and A's endpoint is untouched.
    await expect(
      f.asB((s) => core.deleteWebhookEndpoint(s, f.b.id, f.ub, endpoint.id)),
    ).rejects.toMatchObject({ reason: 'NOT_FOUND' });
    expect(await aWebhookEndpoints(f)).toEqual(before);
  },
  emitWebhookEvent: async (f) => {
    await clearWebhooks(f);
    await core.createWebhookEndpoint(f.tx, {
      workspaceId: f.a.id,
      actorUserId: f.ua,
      url: 'https://hooks.example.com/a',
    });
    const deliveries = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s.select({ id: schema.webhookDelivery.id }).from(schema.webhookDelivery),
      );
    const before = await deliveries();
    const event = {
      type: 'status.changed' as const,
      eventKey: 'xt-event',
      sourceId: 'xt-source',
      changes: ['stage'],
    };
    // B has no endpoint: an event in B reaches nobody, and from B's scope A's workspace is a tenancy violation.
    expect(
      await f.asB((s) => core.emitWebhookEvent({ db: s }, { ...event, workspaceId: f.b.id })),
    ).toBe(0);
    await expect(
      f.asB((s) => core.emitWebhookEvent({ db: s }, { ...event, workspaceId: f.a.id })),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await deliveries()).toEqual(before);
  },
  getUsage: async (f) => {
    await core.increment({ db: f.tx, workspaceId: f.a.id }, 'ocr.pages', 9, {
      idempotencyKey: 'xt-usage-read',
    });
    expect(await f.asB((s) => core.getUsage({ db: s, workspaceId: f.b.id }, 'ocr.pages'))).toBe(0);
    await expect(
      f.asB((s) => core.getUsage({ db: s, workspaceId: f.a.id }, 'ocr.pages')),
    ).rejects.toBeInstanceOf(TenancyError);
  },
  reserve: async (f) => {
    await budgetA(f);
    await core.reserve(aCtx(f), { estimatePaise: 100, purpose: 'xt.probe' });
    const before = await aBudgetState(f);
    await expect(
      f.asB((s) =>
        core.reserve(
          { db: s, workspaceId: f.a.id, now: () => USAGE_NOW },
          { estimatePaise: 1, purpose: 'xt.probe' },
        ),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aBudgetState(f)).toEqual(before);
    // B reserving for itself holds B's own budget and never counts A's reservation.
    await core.setBudgetOverride(bCtx(f), {
      limitPaise: 1_000,
      reason: 'xt fixture',
      expiresAt: new Date(USAGE_NOW.getTime() + 86_400_000),
      staffUserId: f.ub,
    });
    // B holds its own seeded 100; 900 more fits exactly, so A's 200 reserved paise are not counted.
    const own = await core.reserve(bCtx(f), { estimatePaise: 900, purpose: 'xt.probe' });
    expect(own.workspaceId).toBe(f.b.id);
    expect((await aBudgetState(f)).reservations).toEqual(before.reservations);
  },
  commit: async (f) => {
    await budgetA(f);
    const held = await core.reserve(aCtx(f), { estimatePaise: 100, purpose: 'xt.probe' });
    const before = await aBudgetState(f);
    // B's own context with A's reservation is refused; A's context inside B's scope is a violation.
    await expect(core.commit(bCtx(f), held, 50)).rejects.toBeInstanceOf(TypeError);
    await expect(
      f.asB((s) => core.commit({ db: s, workspaceId: f.a.id, now: () => USAGE_NOW }, held, 50)),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aBudgetState(f)).toEqual(before);
  },
  release: async (f) => {
    await budgetA(f);
    const held = await core.reserve(aCtx(f), { estimatePaise: 100, purpose: 'xt.probe' });
    const before = await aBudgetState(f);
    await expect(core.release(bCtx(f), held)).rejects.toBeInstanceOf(TypeError);
    await expect(
      f.asB((s) => core.release({ db: s, workspaceId: f.a.id, now: () => USAGE_NOW }, held)),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aBudgetState(f)).toEqual(before);
  },
  reapExpiredReservations: async (f) => {
    await budgetA(f);
    const old = new Date(USAGE_NOW.getTime() - 3_600_000);
    await core.reserve({ ...aCtx(f), now: () => old }, { estimatePaise: 100, purpose: 'xt.probe' });
    const before = await aBudgetState(f);
    expect(before.reservations.length).toBeGreaterThan(1);
    await expect(
      f.asB((s) =>
        core.reapExpiredReservations({ db: s, workspaceId: f.a.id, now: () => USAGE_NOW }),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    // B reaping its own workspace deletes none of A's expired rows.
    expect(await core.reapExpiredReservations(bCtx(f))).toBe(0);
    expect(await aBudgetState(f)).toEqual(before);
  },
  getAiBudget: async (f) => {
    await budgetA(f);
    const asB = await f.asB((s) =>
      core.getAiBudget({ db: s, workspaceId: f.b.id, now: () => USAGE_NOW }),
    );
    expect(asB).not.toEqual({ budgetPaise: 100_000, source: 'override' });
    await expect(
      f.asB((s) => core.getAiBudget({ db: s, workspaceId: f.a.id, now: () => USAGE_NOW })),
    ).rejects.toBeInstanceOf(TenancyError);
  },
  setBudgetOverride: async (f) => {
    const before = await aBudgetState(f);
    await expect(
      f.asB((s) =>
        core.setBudgetOverride(
          { db: s, workspaceId: f.a.id, now: () => USAGE_NOW },
          {
            limitPaise: 1,
            reason: 'xt attack',
            expiresAt: new Date(USAGE_NOW.getTime() + 86_400_000),
            staffUserId: f.ub,
          },
        ),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aBudgetState(f)).toEqual(before);
  },
  expireBudgetOverride: async (f) => {
    await budgetA(f);
    const [target] = await inWorkspace(f.tx, f.a.id, (s) =>
      s.select({ id: schema.budgetOverride.id }).from(schema.budgetOverride),
    );
    if (!target) throw new Error('no override seeded for A');
    const overrides = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s
          .select({
            id: schema.budgetOverride.id,
            expiresAt: schema.budgetOverride.expiresAt,
            expiredAt: schema.budgetOverride.expiredAt,
          })
          .from(schema.budgetOverride)
          .orderBy(schema.budgetOverride.id),
      );
    const before = { state: await aBudgetState(f), overrides: await overrides() };
    const input = { overrideId: target.id, reason: 'xt attack', staffUserId: f.ub };
    // B's own context cannot reach A's override; A's context inside B's scope is a violation.
    await expect(core.expireBudgetOverride(bCtx(f), input)).rejects.toBeInstanceOf(TypeError);
    await expect(
      f.asB((s) =>
        core.expireBudgetOverride({ db: s, workspaceId: f.a.id, now: () => USAGE_NOW }, input),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    expect({ state: await aBudgetState(f), overrides: await overrides() }).toEqual(before);
  },
  activeOverride: async (f) => {
    await budgetA(f);
    // The query filters by workspace and RLS hides A's rows from B's scope, so B sees none.
    expect(await f.asB((s) => core.activeOverride(s, f.a.id, USAGE_NOW))).toBeUndefined();
    expect(await f.asB((s) => core.activeOverride(s, f.b.id, USAGE_NOW))).toBeUndefined();
  },
  assertWithinFairUse: async (f) => {
    // A's metered OCR pages are A's own: B's fair-use check never counts them.
    await core.increment(aCtx(f), 'ocr.pages', 1_000_000, { idempotencyKey: 'xt-fair-use' });
    const before = await aBudgetState(f);
    await expect(
      f.asB((s) =>
        core.assertWithinFairUse(
          { db: s, workspaceId: f.a.id, now: () => USAGE_NOW },
          'ocr.pages',
          1,
        ),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    await f.asB((s) =>
      core.assertWithinFairUse(
        { db: s, workspaceId: f.b.id, now: () => USAGE_NOW },
        'ocr.pages',
        1,
      ),
    );
    expect((await aBudgetState(f)).usage).toEqual(before.usage);
  },
  checkAiBudgetThresholds: async (f) => {
    await budgetA(f);
    await core.increment(aCtx(f), 'ai.spend_paise', 100_000, { idempotencyKey: 'xt-threshold' });
    const before = await aBudgetState(f);
    const notifications = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s.select({ id: schema.notification.id }).from(schema.notification),
      );
    const notificationsBefore = await notifications();
    const delivered: unknown[] = [];
    const enqueueDelivery = (job: unknown) => {
      delivered.push(job);
      return Promise.resolve();
    };
    await expect(
      f.asB((s) =>
        core.checkAiBudgetThresholds({
          db: s,
          workspaceId: f.a.id,
          now: () => USAGE_NOW,
          enqueueDelivery,
        }),
      ),
    ).rejects.toBeInstanceOf(TenancyError);
    // B's own check sees B's spend (none), not A's exceeded budget, and notifies nobody.
    const own = await core.checkAiBudgetThresholds({ ...bCtx(f), enqueueDelivery });
    expect(own).toMatchObject({ level: 'ok', notified: 0 });
    expect(delivered).toEqual([]);
    expect(await notifications()).toEqual(notificationsBefore);
    expect(await aBudgetState(f)).toEqual(before);
  },
  getWorkspaceFairnessConcurrency: async (f) => {
    await expect(
      f.asB((s) => core.getWorkspaceFairnessConcurrency(s, f.a.id, USAGE_NOW)),
    ).rejects.toBeInstanceOf(TenancyError);
    const own = await f.asB((s) => core.getWorkspaceFairnessConcurrency(s, f.b.id, USAGE_NOW));
    expect(own).toBeGreaterThanOrEqual(1);
  },
  reconcileAiCalls: async (f) => {
    // A's seeded ai_call plus a ledger row for it; B's reconciliation sees neither.
    const aiCallId = f.a.rows.ai_call?.aiCallId;
    if (aiCallId === undefined) throw new Error('two-tenant ai_call seed missing');
    await core.increment({ db: f.tx, workspaceId: f.a.id }, 'ai.spend_paise', 3, {
      idempotencyKey: 'xt-usage-reconcile',
      metadata: { ai_call_id: aiCallId },
    });
    const before = await aUsage(f);
    const own = await f.asB((s) => core.reconcileAiCalls({ db: s, workspaceId: f.b.id }));
    expect(own.mismatches.map((m) => m.aiCallId)).not.toContain(aiCallId);
    expect(own.matched).toBe(0);
    await expect(
      f.asB((s) => core.reconcileAiCalls({ db: s, workspaceId: f.a.id })),
    ).rejects.toBeInstanceOf(TenancyError);
    expect(await aUsage(f)).toEqual(before);
  },
  // judgment alerts (#497): B on A's matter is denied; A's tags are unchanged.
  listTags: async (f) => {
    const matterId = f.a.rows.matter_issue_tag?.matterId ?? '';
    await expectDenied(
      f.asB((s) => core.listTags(s, { workspaceId: f.a.id, userId: f.ub }, matterId)),
    );
    await expectDenied(
      f.asB((s) => core.listTags(s, { workspaceId: f.b.id, userId: f.ub }, matterId)),
    );
  },
  addTag: async (f) => {
    const matterId = f.a.rows.matter_issue_tag?.matterId ?? '';
    await expectDenied(
      f.asB((s) =>
        core.addTag(
          s,
          { workspaceId: f.b.id, userId: f.ub },
          { matterId, statute: 'IPC', section: '420' },
        ),
      ),
    );
    const tags = await inWorkspace(f.tx, f.a.id, (s) =>
      s.select().from(schema.matterIssueTag).where(eq(schema.matterIssueTag.matterId, matterId)),
    );
    expect(tags).toHaveLength(1);
  },
  proposeTags: async (f) => {
    const matterId = f.a.rows.matter_issue_tag?.matterId ?? '';
    const tag = {
      statute: 'IPC',
      section: '420',
      issue: null,
      confidence: 0.9,
      status: 'proposed' as const,
      source: 'ai' as const,
    };
    await expectDenied(
      f.asB((s) => core.proposeTags(s, { workspaceId: f.b.id, userId: f.ub }, matterId, [tag])),
    );
  },
  confirmTag: async (f) => {
    const matterId = f.a.rows.matter_issue_tag?.matterId ?? '';
    const tagId = f.a.rows.matter_issue_tag?.id ?? '';
    await expectDenied(
      f.asB((s) => core.confirmTag(s, { workspaceId: f.b.id, userId: f.ub }, { matterId, tagId })),
    );
  },
  dismissTag: async (f) => {
    const matterId = f.a.rows.matter_issue_tag?.matterId ?? '';
    const tagId = f.a.rows.matter_issue_tag?.id ?? '';
    await expectDenied(
      f.asB((s) => core.dismissTag(s, { workspaceId: f.b.id, userId: f.ub }, { matterId, tagId })),
    );
    const [row] = await inWorkspace(f.tx, f.a.id, (s) =>
      s.select().from(schema.matterIssueTag).where(eq(schema.matterIssueTag.id, tagId)),
    );
    expect(row?.status).toBe('confirmed');
  },
  listRelevantJudgments: async (f) => {
    const matterId = f.a.rows.judgment_alert?.matterId ?? '';
    await expectDenied(
      f.asB((s) => core.listRelevantJudgments(s, { workspaceId: f.b.id, userId: f.ub }, matterId)),
    );
  },
  // fact-pattern search (#896): B naming A's workspace is denied and spends none of A's searches.
  searchAuthorities: async (f) => {
    await expectDenied(
      f.asB((s) => core.searchAuthorities(s, bActsOnA(f), { query: 'surgery without consent' })),
    );
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'research.searches')).toBe(0);
  },
  // research page reads (#1174): B naming A's workspace is denied and A's research usage is unchanged.
  classifyResearchQuery: async (f) => {
    await expectDenied(
      f.asB((s) => core.classifyResearchQuery(s, bActsOnA(f), { query: '483 BNSS' })),
    );
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'research.searches')).toBe(0);
  },
  getCorpusCoverage: async (f) => {
    await expectDenied(f.asB((s) => core.getCorpusCoverage(s, bActsOnA(f))));
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'research.searches')).toBe(0);
  },
  getJudgmentReaderView: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.getJudgmentReaderView(s, bActsOnA(f), {
          judgmentId: '00000000-0000-4000-8000-000000000000',
        }),
      ),
    );
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'research.searches')).toBe(0);
  },
  // grounded matter copilot (#1115): B naming A's workspace or matter is denied; A's usage and audit rows are unchanged.
  askCopilot: async (f) => {
    const matterId = f.a.rows.judgment_alert?.matterId ?? undefined;
    const asked = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s
          .select({ id: schema.auditEvent.id })
          .from(schema.auditEvent)
          .where(eq(schema.auditEvent.action, 'copilot.asked')),
      );
    const before = await asked();
    await expectDenied(
      f.asB((s) =>
        core.askCopilot(s, bActsOnA(f), {
          question: 'surgery without consent',
          ...(matterId === undefined ? {} : { matterId }),
        }),
      ),
    );
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'copilot.questions')).toBe(0);
    expect(await asked()).toEqual(before);
  },
  rerunAuthoritySearch: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.rerunAuthoritySearch(s, bActsOnA(f), {
          plan: {
            query: 'surgery without consent',
            factDescription: 'surgery without consent',
            keywords: ['surgery'],
            subjectAreas: [],
            statutes: [],
            courts: [],
            courtLevel: null,
            dateFrom: null,
            dateTo: null,
            outcome: null,
            offenceDate: null,
            planner: 'heuristic',
          },
        }),
      ),
    );
    expect(await core.getUsage({ db: f.tx, workspaceId: f.a.id }, 'research.searches')).toBe(0);
  },
  // research notes and provider templates (#80): B on A's matter or workspace is denied; A's rows are unchanged.
  listNotes: async (f) => {
    await expectDenied(f.asB((s) => core.listNotes(s, bActsOnA(f), aNote(f).matterId)));
    await expectDenied(
      f.asB((s) => core.listNotes(s, { workspaceId: f.b.id, userId: f.ub }, aNote(f).matterId)),
    );
  },
  createNote: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.createNote(s, bActsOnA(f), { matterId: aNote(f).matterId, title: 'B was here' }),
      ),
    );
    expect(await aNotes(f)).toHaveLength(1);
  },
  updateNote: async (f) => {
    const { matterId, id: noteId } = aNote(f);
    await expectDenied(
      f.asB((s) => core.updateNote(s, bActsOnA(f), { matterId, noteId, title: 'x', body: 'x' })),
    );
    expect((await aNotes(f))[0]?.title).toBe('xt note');
  },
  deleteNote: async (f) => {
    const { matterId, id: noteId } = aNote(f);
    await expectDenied(f.asB((s) => core.deleteNote(s, bActsOnA(f), { matterId, noteId })));
    expect(await aNotes(f)).toHaveLength(1);
  },
  addAuthority: async (f) => {
    const { matterId, id: noteId } = aNote(f);
    await expectDenied(
      f.asB((s) =>
        core.addAuthority(s, bActsOnA(f), { matterId, noteId, authority: { label: 'x' } }),
      ),
    );
    expect((await aNotes(f))[0]?.authorities).toEqual([]);
  },
  removeAuthority: async (f) => {
    const { matterId, id: noteId } = aNote(f);
    await expectDenied(
      f.asB((s) => core.removeAuthority(s, bActsOnA(f), { matterId, noteId, index: 0 })),
    );
  },
  setAuthorityPinned: async (f) => {
    const { matterId, id: noteId } = aNote(f);
    await expectDenied(
      f.asB((s) =>
        core.setAuthorityPinned(s, bActsOnA(f), { matterId, noteId, index: 0, pinned: true }),
      ),
    );
  },
  getResearchFacts: async (f) => {
    await expectDenied(f.asB((s) => core.getResearchFacts(s, bActsOnA(f), aNote(f).matterId)));
  },
  listProviderTemplates: async (f) => {
    await expectDenied(f.asB((s) => core.listProviderTemplates(s, bActsOnA(f))));
  },
  saveProviderTemplate: async (f) => {
    await expectDenied(
      f.asB((s) =>
        core.saveProviderTemplate(s, bActsOnA(f), {
          key: 'xt-provider',
          label: 'B',
          urlTemplate: 'https://b.example.test/?q={q}',
        }),
      ),
    );
    const [row] = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.researchProvider));
    expect(row?.label).toBe('XT provider');
  },
  removeProviderTemplate: async (f) => {
    await expectDenied(f.asB((s) => core.removeProviderTemplate(s, bActsOnA(f), 'xt-provider')));
    const rows = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.researchProvider));
    expect(rows).toHaveLength(1);
  },
  listLinkProviders: async (f) => {
    await expectDenied(f.asB((s) => core.listLinkProviders(s, bActsOnA(f))));
  },
  listWorkspaceNotices: async (f) => {
    const noticeId = f.a.rows.notice_match?.noticeId ?? '';
    // B asking for A's workspace gets nothing (or is refused); B's own list never holds A's match.
    const asA = await f
      .asB((s) => core.listWorkspaceNotices(s, { workspaceId: f.a.id, userId: f.ub }))
      .catch(() => []);
    expect(asA).toEqual([]);
    const own = await f.asB((s) =>
      core.listWorkspaceNotices(s, { workspaceId: f.b.id, userId: f.ub }),
    );
    expect(own.map((n) => n.id)).not.toContain(noticeId);
  },
  getPublicCase: async (f) => {
    // B's key asking for A's case: nothing, whatever the CNR (A's workspace is never B's scope).
    const cnr = 'KABC010000012024';
    const asA = await f
      .asB((s) => core.getPublicCase(s, { workspaceId: f.a.id, userId: f.ub }, cnr))
      .catch(() => null);
    expect(asA).toBeNull();
    expect(
      await f.asB((s) => core.getPublicCase(s, { workspaceId: f.b.id, userId: f.ub }, cnr)),
    ).toBeNull();
  },
  listPublicCauseLists: async (f) => {
    const asA = await f
      .asB((s) =>
        core.listPublicCauseLists(s, { workspaceId: f.a.id, userId: f.ub }, { advocate: 'x' }),
      )
      .catch(() => []);
    expect(asA).toEqual([]);
    const own = await f.asB((s) =>
      core.listPublicCauseLists(s, { workspaceId: f.b.id, userId: f.ub }, { advocate: 'x' }),
    );
    expect(own).toEqual([]);
  },
  listPublicOrders: async (f) => {
    const cnr = 'KABC010000012024';
    const asA = await f
      .asB((s) => core.listPublicOrders(s, { workspaceId: f.a.id, userId: f.ub }, { caseCnr: cnr }))
      .catch(() => []);
    expect(asA).toEqual([]);
    const own = await f.asB((s) =>
      core.listPublicOrders(s, { workspaceId: f.b.id, userId: f.ub }, { caseCnr: cnr }),
    );
    expect(own).toEqual([]);
  },
  listPublicNotices: async (f) => {
    // Global notices only: no record names a workspace, and the seeded personal-class sources give none.
    const notices = await f.asB((s) => core.listPublicNotices(s, {}));
    expect(JSON.stringify(notices)).not.toContain(f.a.id);
    expect(notices.every((n) => !Number.isNaN(n.asOf.getTime()) && !('provenance' in n))).toBe(
      true,
    );
  },
  listMatterNotices: async (f) => {
    const matterId = f.a.rows.notice_match?.matterId ?? '';
    // B's scope (already open) asking for A's matter: not found (a nested A scope would be refused).
    await expectDenied(
      f.asB((s) => core.listMatterNotices(s, { workspaceId: f.b.id, userId: f.ub }, matterId)),
    );
  },
  listBenchNoticeAlerts: async (f) => {
    const matterId = f.a.rows.notice_match?.matterId ?? '';
    // B asking for A's workspace or A's matter gets nothing (or is refused); A's rows are unchanged.
    const aBefore = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.noticeMatch));
    const asA = await f
      .asB((s) => core.listBenchNoticeAlerts(s, { workspaceId: f.a.id, userId: f.ub }))
      .catch(() => []);
    expect(asA).toEqual([]);
    const onMatter = await f.asB((s) =>
      core.listBenchNoticeAlerts(s, { workspaceId: f.b.id, userId: f.ub }, { matterId }),
    );
    expect(onMatter).toEqual([]);
    const aAfter = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.noticeMatch));
    expect(aAfter).toEqual(aBefore);
  },
  notifyBenchNoticeAlerts: async (f) => {
    // A notice matched to B alerts B's members only; A's notifications are exactly as they were.
    const [forum] = await f.tx
      .select({ id: schema.forum.id })
      .from(schema.forum)
      .where(eq(schema.forum.code, 'in.tn.madras-hc.madurai'));
    const [noticeRow] = await f.tx
      .insert(schema.notice)
      .values({
        sourceId: 'in.tn.madras-hc.notices',
        forumCodes: ['in.tn.madras-hc.madurai'],
        kind: 'circular',
        title: 'Special bench for W.P. matters',
        issuedOn: '2026-11-02',
        url: `https://notices.example.test/xt/bench/${randomUUID()}`,
        sourceType: 'adapter',
        sourceRef: 'xt',
      })
      .returning({ id: schema.notice.id });
    const noticeId = noticeRow?.id ?? '';
    await inWorkspace(f.tx, f.b.id, async (s) => {
      const [m] = await s
        .insert(schema.matter)
        .values({ workspaceId: f.b.id, title: 'XT bench matter', practiceArea: 'civil' })
        .returning({ id: schema.matter.id });
      const [p] = await s
        .insert(schema.proceeding)
        .values({
          workspaceId: f.b.id,
          matterId: m?.id ?? '',
          forumId: forum?.id ?? '',
          caseTypeCode: 'WP',
          caseTypeRaw: 'W.P.',
          filingNo: 'F-XT-BENCH',
          sourceType: 'manual',
        })
        .returning({ id: schema.proceeding.id });
      await s.insert(schema.listing).values({
        workspaceId: f.b.id,
        proceedingId: p?.id ?? '',
        listDate: '2026-11-05',
        listType: 'daily',
        stageRaw: 'For Orders',
        sourceType: 'manual',
      });
      await s.insert(schema.noticeMatch).values({
        workspaceId: f.b.id,
        noticeId,
        forumId: forum?.id ?? '',
        matterId: m?.id ?? '',
        reason: 'matter_forum',
      });
    });
    const aBefore = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.notification));
    const sent = await core.notifyBenchNoticeAlerts(
      { db: f.tx, enqueueDelivery: () => Promise.resolve() },
      [{ workspaceId: f.b.id, noticeId }],
    );
    const bRows = await inWorkspace(f.tx, f.b.id, (s) =>
      s
        .select()
        .from(schema.notification)
        .where(eq(schema.notification.dedupeKey, `bench-notice:${noticeId}`)),
    );
    expect(bRows).toHaveLength(sent);
    const aAfter = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.notification));
    expect(aAfter).toEqual(aBefore);
  },
  scanJudgments: async (f) => {
    const deps = { db: f.tx, enqueueDelivery: () => Promise.resolve() };
    // B's scan sees none of A's tags; a malformed workspace id finds nothing.
    const report = await core.scanJudgments(deps, 'not-a-uuid');
    expect(report).toEqual({ judgments: 0, alerts: 0, notified: 0 });
    const asB = await core.scanJudgments(deps, f.b.id);
    expect(asB.notified).toBe(0);
    const alerts = await inWorkspace(f.tx, f.a.id, (s) => s.select().from(schema.judgmentAlert));
    expect(alerts.every((a) => a.notifiedAt === null)).toBe(true);
  },
  // drafts (#768): B on A's draft, version or export is denied; A's drafts and exports are unchanged.
  ...draftingCases(),
  ...povCases(),
  // Stale-matter attention (#70): B on A's matter and snooze is denied or sees nothing; A is unchanged.
  detectAttention: async (f) => {
    const aMatter = String(f.a.rows.attention_snooze?.matterId);
    const before = await aSnoozes(f);
    const asB = { userId: f.ub, workspaceId: f.b.id };
    const flags = await core.detectAttention({ db: f.tx }, asB, { matterId: aMatter });
    expect(flags).toEqual([]);
    expect((await core.detectAttention({ db: f.tx }, asB)).map((x) => x.matterId)).not.toContain(
      aMatter,
    );
    await expectDenied(core.detectAttention({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }));
    expect(await aSnoozes(f)).toEqual(before);
  },
  countAttention: async (f) => {
    await expectDenied(core.countAttention({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }));
  },
  scanWorkspaceAttention: async (f) => {
    // The scan opens the workspace it is given: from inside B's scope, A's is refused outright.
    const before = await aSnoozes(f);
    await expect(f.asB((s) => core.scanWorkspaceAttention({ db: s }, f.a.id))).rejects.toThrow(
      /different workspace/,
    );
    expect(await aSnoozes(f)).toEqual(before);
  },
  snoozeFlag: async (f) => {
    const before = await aSnoozes(f);
    await expectDenied(
      core.snoozeFlag(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        {
          kind: 'snooze',
          matterId: String(f.a.rows.attention_snooze?.matterId),
          rule: null,
          until: '2099-01-01',
          reason: 'x',
        },
      ),
    );
    expect(await aSnoozes(f)).toEqual(before);
  },
  dismissFlag: async (f) => {
    const before = await aSnoozes(f);
    await expectDenied(
      core.dismissFlag(
        { db: f.tx },
        { userId: f.ub, workspaceId: f.a.id },
        { kind: 'dismiss', matterId: String(f.a.rows.attention_snooze?.matterId), rule: null },
      ),
    );
    expect(await aSnoozes(f)).toEqual(before);
  },
  liftSnooze: async (f) => {
    const before = await aSnoozes(f);
    const snoozeId = String(f.a.rows.attention_snooze?.snoozeId);
    await expectDenied(
      core.liftSnooze({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, { snoozeId }),
    );
    // From B's own scope A's snooze does not exist.
    await expectDenied(
      core.liftSnooze({ db: f.tx }, { userId: f.ub, workspaceId: f.b.id }, { snoozeId }),
    );
    expect(await aSnoozes(f)).toEqual(before);
  },
  listSnoozes: async (f) => {
    const matterId = String(f.a.rows.attention_snooze?.matterId);
    await expectDenied(
      core.listSnoozes({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, matterId),
    );
    await expectDenied(
      core.listSnoozes({ db: f.tx }, { userId: f.ub, workspaceId: f.b.id }, matterId),
    );
  },
  setStaleDays: async (f) => {
    const read = () =>
      inWorkspace(f.tx, f.a.id, (s) =>
        s
          .select({ days: schema.workspaceSettings.attentionStaleDays })
          .from(schema.workspaceSettings),
      );
    const before = await read();
    await expectDenied(
      core.setStaleDays({ db: f.tx }, { userId: f.ub, workspaceId: f.a.id }, { days: 90 }),
    );
    expect(await read()).toEqual(before);
  },
  // Limitation tracker (#940): the flag is on; B claiming A's workspace is refused and A is unchanged.
  loadRuleTable: async (f) => {
    const before = await aLimitation(f);
    await expectDenied(
      core.loadRuleTable(limitationDeps(f), bActsOnA(f), {
        version: 'x-1',
        rules: [
          {
            code: 'x.rule',
            title: 'x',
            statute: 'x',
            periodValue: 1,
            periodUnit: 'days',
            startEvent: 'order_date',
            condonable: false,
          },
        ],
      }),
    );
    expect(await aLimitation(f)).toEqual(before);
  },
  listRules: async (f) => {
    await expectDenied(core.listRules(limitationDeps(f), bActsOnA(f)));
  },
  computeLimitation: async (f) => {
    const before = await aLimitation(f);
    await expectDenied(
      core.computeLimitation(limitationDeps(f), bActsOnA(f), {
        matterId: randomUUID(),
        ruleCode: 'x.rule',
        startDate: '2026-01-01',
      }),
    );
    expect(await aLimitation(f)).toEqual(before);
  },
  confirmLimitation: async (f) => {
    const before = await aLimitation(f);
    await expectDenied(
      core.confirmLimitation(limitationDeps(f), bActsOnA(f), { computationId: randomUUID() }),
    );
    await expectDenied(
      core.confirmLimitation(
        limitationDeps(f),
        { userId: f.ub, workspaceId: f.b.id },
        { computationId: randomUUID() },
      ),
    );
    expect(await aLimitation(f)).toEqual(before);
  },
  listLimitations: async (f) => {
    await expectDenied(core.listLimitations(limitationDeps(f), bActsOnA(f)));
  },
  // Fees (#83): the flag is on; B claiming A's workspace is refused, and B in its own workspace
  // with A's ids finds nothing; A's fee tables are unchanged.
  createFeeAgreement: async (f) =>
    feesDenied(f, (d, who) => core.createFeeAgreement(d, who, feeAgreementInput(f))),
  updateFeeAgreement: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.updateFeeAgreement(d, who, { agreementId: aFeeIds(f).agreementId, notes: 'x' }),
      true,
    ),
  setFeeAgreementStatus: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.setFeeAgreementStatus(d, who, {
          agreementId: aFeeIds(f).agreementId,
          status: 'active',
        }),
      true,
    ),
  getFeeAgreement: async (f) =>
    feesDenied(
      f,
      (d, who) => core.getFeeAgreement(d, who, { agreementId: aFeeIds(f).agreementId }),
      true,
    ),
  listFeeAgreements: async (f) => {
    await feesDenied(f, (d, who) => core.listFeeAgreements(d, who));
    const own = await core.listFeeAgreements(feesDeps(f), asBInB(f));
    expect(own.filter((r) => r.workspaceId === f.a.id)).toEqual([]);
  },
  prepareFeeInvoice: async (f) =>
    feesDenied(f, (d, who) =>
      core.prepareFeeInvoice(d, who, { invoice: feeInvoiceInput(f), supplier: FEE_SUPPLIER }),
    ),
  createDraftInvoice: async (f) =>
    feesDenied(f, (d, who) =>
      core.createDraftInvoice(d, who, { invoice: feeInvoiceInput(f), supplier: FEE_SUPPLIER }),
    ),
  updateDraftInvoice: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.updateDraftInvoice(d, who, {
          invoiceId: aFeeIds(f).invoiceId,
          invoice: feeInvoiceInput(f),
          supplier: FEE_SUPPLIER,
        }),
      true,
    ),
  discardDraftInvoice: async (f) =>
    feesDenied(
      f,
      (d, who) => core.discardDraftInvoice(d, who, { invoiceId: aFeeIds(f).invoiceId }),
      true,
    ),
  issueInvoice: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.issueInvoice(d, who, { invoiceId: aFeeIds(f).invoiceId, supplier: FEE_SUPPLIER }),
      true,
    ),
  recordPayment: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.recordPayment(d, who, {
          invoiceId: aFeeIds(f).invoiceId,
          amountPaise: 100,
          method: 'upi',
          receivedOn: '2026-11-03',
        }),
      true,
    ),
  issueCreditNote: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.issueCreditNote(d, who, {
          invoiceId: aFeeIds(f).invoiceId,
          amountPaise: 1,
          reason: 'x',
          occurredOn: '2026-11-03',
        }),
      true,
    ),
  getInvoice: async (f) =>
    feesDenied(f, (d, who) => core.getInvoice(d, who, { invoiceId: aFeeIds(f).invoiceId }), true),
  listInvoices: async (f) => {
    await feesDenied(f, (d, who) => core.listInvoices(d, who));
    const own = await core.listInvoices(feesDeps(f), asBInB(f));
    expect(own.filter((r) => r.workspaceId === f.a.id)).toEqual([]);
  },
  recordClientExpense: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.recordClientExpense(d, who, {
          personId: aFeeIds(f).personId,
          amountPaise: 100,
          description: 'x',
          occurredOn: '2026-11-03',
        }),
      true,
    ),
  recordClientReceipt: async (f) =>
    feesDenied(
      f,
      (d, who) =>
        core.recordClientReceipt(d, who, {
          personId: aFeeIds(f).personId,
          amountPaise: 100,

          receivedOn: '2026-11-03',
        }),
      true,
    ),
  listLedger: async (f) => {
    await feesDenied(f, (d, who) => core.listLedger(d, who, { personId: aFeeIds(f).personId }));
    expect(
      await core.listLedger(feesDeps(f), asBInB(f), { personId: aFeeIds(f).personId }),
    ).toEqual([]);
  },
  // Supplier state (#963): B claiming A's workspace is refused; B in its own workspace reads and
  // writes only its own code, and A's settings are unchanged.
  getFeeSupplierState: async (f) => {
    await feesDenied(f, (d, who) => core.getFeeSupplierState(d, who));
    expect(await core.getFeeSupplierState(feesDeps(f), asBInB(f))).toBeNull();
  },
  listFeeClients: async (f) => {
    await feesDenied(f, (d, who) => core.listFeeClients(d, who));
    const own = await core.listFeeClients(feesDeps(f), asBInB(f));
    expect(own.map((c) => c.id)).not.toContain(aFeeIds(f).personId);
  },
  setFeeSupplierState: async (f) => {
    await feesDenied(f, (d, who) => core.setFeeSupplierState(d, who, { stateCode: '29' }));
    const before = await aFees(f);
    expect(await core.setFeeSupplierState(feesDeps(f), asBInB(f), { stateCode: '29' })).toBe('29');
    expect(await core.getFeeSupplierState(feesDeps(f), asBInB(f))).toBe('29');
    expect(await aFees(f)).toEqual(before);
  },
  getClientBalance: async (f) => {
    await feesDenied(f, (d, who) =>
      core.getClientBalance(d, who, { personId: aFeeIds(f).personId }),
    );
    expect(
      await core.getClientBalance(feesDeps(f), asBInB(f), { personId: aFeeIds(f).personId }),
    ).toBe(0);
  },
};

const limitationDeps = (f: Fixture) => ({
  db: f.tx,
  flagEnabled: () => Promise.resolve(true),
});
const aLimitation = (f: Fixture) =>
  inWorkspace(f.tx, f.a.id, async (s) => [
    await s.select().from(schema.limitationRule),
    await s.select().from(schema.limitationComputation),
  ]);

const feesDeps = (f: Fixture) => ({ db: f.tx, flagEnabled: () => Promise.resolve(true) });
const FEE_SUPPLIER = { name: 'Chambers', stateCode: '27', gstin: '27ABCDE1234F1Z5' };
const aFeeIds = (f: Fixture) => ({
  agreementId: String(f.a.rows.fee_agreement?.id),
  invoiceId: String(f.a.rows.fee_invoice?.id),
  matterId: String(f.a.rows.fee_agreement?.['matterId']),
  personId: String(f.a.rows.fee_agreement?.['personId']),
});
const feeAgreementInput = (f: Fixture) => ({
  matterId: aFeeIds(f).matterId,
  personId: aFeeIds(f).personId,
  basis: 'fixed',
  amountPaise: 500_000,
  gstTreatment: 'forward_charge',
  startsOn: '2026-11-01',
});
const feeInvoiceInput = (f: Fixture) => ({
  matterId: aFeeIds(f).matterId,
  personId: aFeeIds(f).personId,
  placeOfSupplyStateCode: '27',
  lines: [
    {
      description: 'Drafting',
      quantity: 1,
      unitPricePaise: 100_000,
      amountPaise: 100_000,
      gstTreatment: 'forward_charge',
    },
  ],
});
const aFees = (f: Fixture) =>
  inWorkspace(f.tx, f.a.id, async (s) => [
    await s.select().from(schema.feeAgreement),
    await s.select().from(schema.feeInvoice),
    await s.select().from(schema.feeInvoiceLine),
    await s.select().from(schema.payment),
    await s.select().from(schema.clientLedgerEntry),
    await s.select().from(schema.workspaceSettings),
  ]);
/**
 * B claiming A's workspace is refused (NOT_FOUND or FORBIDDEN); with `ownScope`, B in its own
 * workspace using A's ids is refused too. A's fee tables are unchanged either way.
 */
async function feesDenied(
  f: Fixture,
  call: (
    deps: ReturnType<typeof feesDeps>,
    who: { userId: string; workspaceId: string },
  ) => Promise<unknown>,
  ownScope = false,
): Promise<void> {
  const before = await aFees(f);
  await expectDenied(call(feesDeps(f), bActsOnA(f)));
  if (ownScope) await expectDenied(call(feesDeps(f), asBInB(f)));
  expect(await aFees(f)).toEqual(before);
}

const registered = Object.entries(SERVICE_TESTS)
  .filter(([, entry]) => entry.test === THIS_FILE)
  .map(([name]) => name);

const owner = createDb({ url: new Secret(testDatabaseUrls().owner), role: 'owner', max: 1 });

beforeAll(async () => {
  // Committed, as `pnpm db:migrate` leaves it: the test db does not carry the forum catalogue.
  await seedForumCatalogue(owner);
});

afterAll(async () => {
  await owner.$client.end();
});

afterEach(() => {
  core.setNotificationJobDeps(null);
  core.setAuditSink(null);
  core.setEntitlements(null);
  core.clearReassignProviders();
});

describe('cross-tenant core services: ub on workspace B against A', () => {
  it('has a case for every service the registry points here', () => {
    expect(registered.filter((name) => !(name in CASES))).toEqual([]);
    expect(Object.keys(CASES).filter((name) => !(name in SERVICE_TESTS))).toEqual([]);
  });

  it.each(registered)('%s', async (name) => {
    const run = CASES[name];
    if (run === undefined) throw new Error(`no cross-tenant case for ${name}`);
    await withTestDb(async (tx) => {
      const seeded = await seedTwoTenants(tx);
      const member = seeded.a.rows.member;
      const invitation = seeded.a.rows.invitation;
      if (!member?.memberId || !member.userId || !invitation?.invitationId || !invitation.token) {
        throw new Error('two-tenant seed rows missing');
      }
      await run({
        ...seeded,
        tx,
        asB: (fn) => inWorkspace(tx, seeded.b.id, fn, seeded.ub),
        aMember: { memberId: member.memberId, userId: member.userId },
        aInvitation: { invitationId: invitation.invitationId, token: invitation.token },
      });
    });
  });
});

// Tracked-case metering (#664) lives in the `@causedeck/core/billing` subpath, not the root index;
// it is registered in BILLING_SERVICE_TESTS and holds the same B-on-A contract.
describe('cross-tenant tracked-case metering: ub on workspace B against A', () => {
  it('has a registry entry for each service tested here', () => {
    expect(Object.keys(BILLING_SERVICE_TESTS).sort()).toEqual([
      'countTrackedCases',
      'getTrackedCaseCharge',
    ]);
  });

  it("counts and charges only B's cases; naming A from B reads nothing", async () => {
    await withTestDb(async (tx) => {
      await seedPlans(tx);
      const seeded = await seedTwoTenants(tx);
      const aId = seeded.a.id;
      const bId = seeded.b.id;
      const asB = <T>(fn: (s: Transaction) => Promise<T>) => inWorkspace(tx, bId, fn, seeded.ub);
      const track = (workspaceId: string, n: number) =>
        inWorkspace(tx, workspaceId, async (s) => {
          const [p] = await s
            .insert(schema.portfolio)
            .values({ workspaceId, name: `Book ${randomUUID().slice(0, 8)}` })
            .returning({ id: schema.portfolio.id });
          await s.insert(schema.portfolioCase).values(
            Array.from({ length: n }, (_, i) => ({
              workspaceId,
              portfolioId: p?.id ?? '',
              caseNumber: `OA/${String(i + 1)}/2026`,
            })),
          );
        });
      for (const workspaceId of [aId, bId]) {
        await inWorkspace(tx, workspaceId, (s) =>
          s
            .update(schema.subscription)
            .set({ planId: 'institution-case-monthly', status: 'active', seats: 1, clerkSeats: 0 })
            .where(eq(schema.subscription.workspaceId, workspaceId)),
        );
        invalidateEntitlements(workspaceId);
      }
      // The two-tenant seed already gives each workspace a portfolio case; count from there.
      const bSeeded = await inWorkspace(tx, bId, (s) => countTrackedCases(s, bId));
      const aSeeded = await inWorkspace(tx, aId, (s) => countTrackedCases(s, aId));
      await track(aId, 5);
      await track(bId, 2);
      const bOwn = bSeeded + 2;

      // B sees only its own cases and is charged for exactly those.
      expect(await asB((s) => countTrackedCases(s, bId))).toBe(bOwn);
      expect(await asB((s) => getTrackedCaseCharge(s, bId))).toEqual({
        planId: 'institution-case-monthly',
        trackedCases: bOwn,
        chargePaise: bOwn * TRACKED_CASE_PRICE_PAISE,
      });
      // Naming A from B is empty: no count, and no charge computed from A's cases.
      expect(await asB((s) => countTrackedCases(s, aId))).toBe(0);
      const naming = await asB((s) => getTrackedCaseCharge(s, aId));
      expect(naming.trackedCases).toBe(0);
      expect(naming.chargePaise).toBe(0);
      // A is untouched and still counts its own.
      expect(await inWorkspace(tx, aId, (s) => countTrackedCases(s, aId))).toBe(aSeeded + 5);
    });
  });
});

// Practice-school progress (#703) lives in the `@causedeck/core/activation` subpath; it is
// registered in ACTIVATION_SERVICE_TESTS. `learn_progress` is keyed by user (FORCE RLS on
// app.user_id), so user B sees and changes nothing of user A's progress.
describe('cross-tenant practice-school progress: ub against ua', () => {
  it('has a registry entry for each service tested here', () => {
    expect(Object.keys(ACTIVATION_SERVICE_TESTS).sort()).toEqual([
      'listCompletedLearnModules',
      'markLearnModuleDone',
      'unmarkLearnModule',
    ]);
  });

  it("lists, marks and un-marks only the caller's own progress, and A is unchanged", async () => {
    await withTestDb(async (tx) => {
      const seeded = await seedTwoTenants(tx);
      const a = { userId: seeded.ua };
      const b = { userId: seeded.ub };
      await markLearnModuleDone(tx, { ...a, slug: 'limitation-basics' });
      await markLearnModuleDone(tx, { ...a, slug: 'court-day-practice' });
      const before = await listCompletedLearnModules(tx, a);
      expect(before.map((e) => e.slug)).toEqual(['court-day-practice', 'limitation-basics']);

      // B sees nothing of A's, and writing B's own rows leaves A's list alone.
      expect(await listCompletedLearnModules(tx, b)).toEqual([]);
      expect(await markLearnModuleDone(tx, { ...b, slug: 'limitation-basics' })).toBe(true);
      expect((await listCompletedLearnModules(tx, b)).map((e) => e.slug)).toEqual([
        'limitation-basics',
      ]);
      // Un-marking as B removes only B's row; A still has hers.
      expect(await unmarkLearnModule(tx, { ...b, slug: 'limitation-basics' })).toBe(true);
      expect(await unmarkLearnModule(tx, { ...b, slug: 'court-day-practice' })).toBe(false);
      expect(await listCompletedLearnModules(tx, a)).toEqual(before);

      // Inside B's scope the table itself shows no row of A's, and a row for A cannot be forged.
      const seen = await withUser(tx, b, (s) => s.select().from(schema.learnProgress));
      expect(seen.some((row) => row.userId === seeded.ua)).toBe(false);
      await expect(
        withUser(tx, b, (s) =>
          s.insert(schema.learnProgress).values({ userId: seeded.ua, moduleSlug: 'using-the-os' }),
        ),
      ).rejects.toBeDefined();
    });
  });
});

// Outward update drafts (#735) live in the `@causedeck/core/outward` subpath, not the root index,
// so the registry does not list them; they hold the same B-on-A contract.
describe('cross-tenant outward drafts: ub on workspace B against A', () => {
  it("denies B on A's draft and matter, and leaves A unchanged", async () => {
    await withTestDb(async (tx) => {
      const seeded = await seedTwoTenants(tx);
      const draftId = seeded.a.rows.outward_draft?.draftId;
      const matterId = seeded.a.rows.matter?.matterId;
      if (typeof draftId !== 'string' || typeof matterId !== 'string') {
        throw new TypeError('two-tenant outward seed rows missing');
      }
      const asBActor = { userId: seeded.ub, workspaceId: seeded.b.id };
      const read = () =>
        inWorkspace(tx, seeded.a.id, async (s) => ({
          drafts: await s.select().from(schema.outwardDraft),
          versions: await s.select().from(schema.outwardDraftVersion),
          logs: await s.select().from(schema.outwardShareLog),
        }));
      const before = await read();
      const deps = { db: tx };
      await expect(
        composeUpdate(deps, asBActor, {
          matterId,
          audience: 'senior_counsel',
        }),
      ).rejects.toBeDefined();
      await expect(saveEdit(deps, asBActor, { draftId, body: 'x' })).rejects.toBeDefined();
      await expect(
        recordShared(deps, asBActor, { draftId, channel: 'download' }),
      ).rejects.toBeDefined();
      await expect(recordCopied(deps, asBActor, { draftId })).rejects.toBeDefined();
      // The read model (#736): B's list holds nothing of A's and cannot open A's draft.
      expect((await listDrafts(deps, asBActor)).map((d) => d.id)).not.toContain(draftId);
      await expect(getDraft(deps, asBActor, draftId)).rejects.toBeDefined();
      expect(await read()).toEqual(before);
      const seenByB = await inWorkspace(
        tx,
        seeded.b.id,
        (s) => s.select().from(schema.outwardDraft).where(eq(schema.outwardDraft.id, draftId)),
        seeded.ub,
      );
      expect(seenByB).toEqual([]);
    });
  });
});
