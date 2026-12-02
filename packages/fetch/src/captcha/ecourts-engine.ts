// The default in-house engine for eCourts captchas (#492, D-053): `createTemplateOcrEngine` over the
// templates trained by `scripts/captcha-train.ts` from the labelled set in `fixtures/ecourts-captchas`.
// eCourts (Securimage) captchas are six lower-case alphanumerics. With no templates file the engine
// reads nothing and returns `null`, so the solver chain falls through to the paid tier: it never guesses.
// The module default export is an `OcrEngine`, usable as `captcha:accuracy --engine <this file>`.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { createTemplateOcrEngine, type GlyphTemplates } from './template-ocr.ts';
import type { OcrEngine } from './solver.ts';

export const ECOURTS_CAPTCHA_LENGTH = 6;

export const ECOURTS_TEMPLATES_PATH = path.join(
  import.meta.dirname,
  '../../fixtures/ecourts-captchas/templates.json',
);

export function loadEcourtsTemplates(file: string = ECOURTS_TEMPLATES_PATH): GlyphTemplates | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as GlyphTemplates;
}

/** Light-grey glyphs under darker curved lines: modal-background ink, line removal, six glyphs. */
export const ECOURTS_SEGMENTATION = {
  denoise: true,
  targetCount: ECOURTS_CAPTCHA_LENGTH,
  searchCuts: true,
} as const;

export function createEcourtsEngine(templates: GlyphTemplates | null): OcrEngine {
  if (templates === null) return { recognize: () => Promise.resolve(null) };
  return createTemplateOcrEngine(templates, {
    ...ECOURTS_SEGMENTATION,
    minLength: ECOURTS_CAPTCHA_LENGTH,
    maxLength: ECOURTS_CAPTCHA_LENGTH,
  });
}

const engine: OcrEngine = createEcourtsEngine(loadEcourtsTemplates());

export default engine;
