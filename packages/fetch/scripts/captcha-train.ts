// Usage: pnpm --filter @causedeck/fetch captcha:train -- [--dir <set>] [--out <templates.json>] [--holdout-every <n>]
// Trains glyph templates for the eCourts engine (#492) from a labelled set (see src/captcha/accuracy.ts)
// and reports first-try accuracy on a held-out split that was NOT used for training: every
// `--holdout-every`-th sample (default 4) is held out, the rest train. Writes the templates JSON.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadLabelledSet, measureAccuracy, splitHeldOut } from '../src/captcha/accuracy.ts';
import {
  ECOURTS_SEGMENTATION,
  ECOURTS_TEMPLATES_PATH,
  createEcourtsEngine,
} from '../src/captcha/ecourts-engine.ts';
import { createLocalSolver } from '../src/captcha/solver.ts';
import { trainGlyphTemplates } from '../src/captcha/template-ocr.ts';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const dir = path.resolve(
  flag('--dir') ?? path.join(import.meta.dirname, '../fixtures/ecourts-captchas'),
);
const out = path.resolve(flag('--out') ?? ECOURTS_TEMPLATES_PATH);
const every = Math.max(2, Number(flag('--holdout-every') ?? '4'));

const samples = loadLabelledSet(dir);
const { train, heldOut } = splitHeldOut(samples, every);
const { templates, used, skipped } = trainGlyphTemplates(train, ECOURTS_SEGMENTATION);
// Three decimals are enough for ink fractions and keep the committed file small.
for (const vectors of Object.values(templates.glyphs))
  for (const v of vectors) v.forEach((x, i) => (v[i] = Math.round(x * 1000) / 1000));
templates.trainedOn = train.map((sample) => sample.name);
writeFileSync(out, `${JSON.stringify(templates)}\n`);

const report = await measureAccuracy(
  heldOut,
  createLocalSolver(createEcourtsEngine(templates), {}),
);
console.log(
  JSON.stringify({
    dir,
    out,
    total: samples.length,
    train: train.length,
    trainUsed: used,
    trainSkipped: skipped,
    heldOut: report.total,
    heldOutCorrect: report.correct,
    heldOutUnreadable: report.unreadable,
    heldOutFirstTryAccuracy: report.firstTryAccuracy,
  }),
);
if (samples.length < 500)
  console.warn('Note: fewer than 500 samples; this is not the real accuracy measurement.');
