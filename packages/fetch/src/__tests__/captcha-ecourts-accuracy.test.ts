// The accuracy gate for the in-house eCourts solver (#492, D-053): first-try accuracy of the default
// engine on the HELD-OUT part of the committed real labelled set (templates never saw it), and the
// rule that the paid tier runs only after a local failure, within its cap.
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createLocalSolver,
  createSolverChain,
  loadLabelledSet,
  measureAccuracy,
  splitHeldOut,
  type CaptchaSolver,
} from '../index.ts';
import { createEcourtsEngine, loadEcourtsTemplates } from '../captcha/ecourts-engine.ts';

const SET = path.join(import.meta.dirname, '../../fixtures/ecourts-captchas');
const MIN_SET = 500;
const BAR = 0.9;
const samples = loadLabelledSet(SET);
const { heldOut } = splitHeldOut(samples);
const templates = loadEcourtsTemplates();

describe('eCourts in-house solver accuracy', () => {
  it('has a real labelled set of 500+ eCourts captcha PNGs with six-character labels', () => {
    expect(samples.length).toBeGreaterThanOrEqual(MIN_SET);
    for (const sample of samples) {
      expect(sample.name).toMatch(/\.png$/);
      expect(sample.label).toMatch(/^[a-z0-9]{6}$/);
    }
  });

  it('never trained on a held-out sample', () => {
    expect(templates?.trainedOn).toBeDefined();
    const trained = new Set(templates?.trainedOn);
    expect(trained.size).toBeGreaterThan(0);
    for (const sample of heldOut) expect(trained.has(sample.name)).toBe(false);
  });

  it(
    `reaches ${String(BAR * 100)}% first-try on the held-out split (unreadable counts as a miss)`,
    { timeout: 120_000 },
    async () => {
      // The recognition loop is CPU-bound; yield between samples so vitest's worker RPC heartbeat
      // is not starved on a slow, coverage-instrumented CI runner.
      const local = createLocalSolver(createEcourtsEngine(templates), {});
      const yielding: CaptchaSolver = {
        tier: local.tier,
        solve: async (challenge) => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          return local.solve(challenge);
        },
      };
      const report = await measureAccuracy(heldOut, yielding);
      expect(report.total).toBe(heldOut.length);
      expect(report.correct + report.unreadable + report.wrong.length).toBe(report.total);
      expect(report.firstTryAccuracy).toBeGreaterThanOrEqual(BAR);
    },
  );

  it('returns null for every image when there are no templates', async () => {
    const engine = createEcourtsEngine(null);
    for (const sample of samples.slice(0, 3))
      expect(await engine.recognize(sample.image)).toBeNull();
  });
});

describe('local then paid chain', () => {
  const image = new Uint8Array([1, 2, 3]);
  const challenge = { image, host: 'services.ecourts.gov.in' };
  const solver = (tier: 'local' | 'paid', text: string | null, cost: number) => {
    const calls = { n: 0 };
    const s: CaptchaSolver = {
      tier,
      solve: () => {
        calls.n += 1;
        return Promise.resolve(text === null ? null : { text, costDollars: cost });
      },
    };
    return { s, calls };
  };

  it('does not call the paid tier when local solves', async () => {
    const local = solver('local', 'abc123', 0);
    const paid = solver('paid', 'zzzzzz', 0.003);
    const chain = createSolverChain({
      local: local.s,
      paid: paid.s,
      dailyCostCapDollars: 1,
      now: () => 0,
    });
    expect(await chain.solve(challenge)).toMatchObject({ solved: true, tier: 'local' });
    expect(paid.calls.n).toBe(0);
  });

  it('calls paid only after a local null, meters its cost and stops at the cap', async () => {
    const local = solver('local', null, 0);
    const paid = solver('paid', 'abc123', 0.003);
    const chain = createSolverChain({
      local: local.s,
      paid: paid.s,
      dailyCostCapDollars: 0.006,
      expectedPaidCostDollars: 0.003,
      now: () => 0,
    });
    expect(await chain.solve(challenge)).toMatchObject({ solved: true, tier: 'paid' });
    expect(await chain.solve(challenge)).toMatchObject({ solved: true, tier: 'paid' });
    expect(chain.spentToday(challenge.host)).toBeCloseTo(0.006);
    expect(await chain.solve(challenge)).toEqual({ solved: false, reason: 'cost_cap_reached' });
    expect(paid.calls.n).toBe(2);
    expect(local.calls.n).toBe(3);
  });
});
