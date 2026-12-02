// The in-house OCR engine behind the `OcrEngine` port (#1078, part of #492): no native dependency
// and no model. A captcha PNG is binarised (Otsu), cut into glyphs at empty columns, each glyph is
// reduced to a fixed grid of ink fractions and matched to the nearest template. Templates come from
// `trainGlyphTemplates` over a labelled set, so the engine is only as good as the set: it reads
// clean, separated, fixed-font captchas, and returns `null` (never a guess) for touching glyphs,
// a wrong glyph count, a non-PNG or a low-confidence match, which the solver chain then sends to
// the paid tier. First-try accuracy on the real labelled set is measured by `measureAccuracy`
// and stays a human deliverable (#492).
import { decodePng, type GrayImage } from './png.ts';
import type { OcrEngine } from './solver.ts';

export const GLYPH_COLS = 8;
export const GLYPH_ROWS = 12;
/** Each shape cue is repeated this many times so it weighs against the 96 grid cells. */
const SHAPE_WEIGHT = 6;

/** Serializable templates: each character with one or more feature vectors. */
export interface GlyphTemplates {
  cols: number;
  rows: number;
  glyphs: Record<string, number[][]>;
  /** Names of the samples the templates were trained on; the accuracy gate checks none is held out. */
  trainedOn?: string[];
}

export interface SegmentationOptions {
  /** Columns with at most this many ink pixels count as empty. Default 0. */
  gapInk?: number;
  /** A glyph narrower than this many columns, or with fewer ink pixels than `minInkPixels`, is noise. */
  minWidth?: number;
  minInkPixels?: number;
  /**
   * Noisy captchas (#492): ink is whatever differs from the modal background tone by `inkMargin`
   * (default 40), then thin strokes (lines drawn over the text) are removed by a morphological
   * opening of radius `openRadius` (default 1). Off by default: the plain Otsu mask is used.
   */
  denoise?: boolean;
  inkMargin?: number;
  toneTolerance?: number;
  closeRadius?: number;
  openRadius?: number;
  /** Cut or merge segments until exactly this many glyphs remain (count-aware segmentation). */
  targetCount?: number;
  /** With `targetCount`, choose the cuts by recognition (dynamic programming) at read time. */
  searchCuts?: boolean;
}

function morph(mask: Uint8Array, w: number, h: number, r: number, erode: boolean): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let hit = erode ? 1 : 0;
      for (let dy = -r; dy <= r && (erode ? hit === 1 : hit === 0); dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          const xx = x + dx;
          const yy = y + dy;
          const v = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : (mask[yy * w + xx] ?? 0);
          if (erode ? v === 0 : v === 1) {
            hit = erode ? 0 : 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
    }
  }
  return out;
}

/** The ink mask for `options`: plain Otsu, or the noise-tolerant mask when `denoise` is set. */
export function inkMask(image: GrayImage, options: SegmentationOptions = {}): Uint8Array {
  if (options.denoise !== true) return binarise(image);
  const hist = new Array<number>(256).fill(0);
  for (const v of image.gray) hist[v] = (hist[v] ?? 0) + 1;
  let bg = 0;
  for (let i = 0; i < 256; i += 1) if ((hist[i] ?? 0) > (hist[bg] ?? 0)) bg = i;
  const margin = options.inkMargin ?? 40;
  // The glyph tone is the commonest non-background tone; strokes drawn over the text in a darker
  // tone (further from the background than `toneTolerance`) are not ink.
  let tone = bg;
  let toneCount = 0;
  for (let i = 0; i < 256; i += 1) {
    const away = bg > 127 ? i <= bg - margin : i >= bg + margin;
    if (away && (hist[i] ?? 0) > toneCount) {
      tone = i;
      toneCount = hist[i] ?? 0;
    }
  }
  const tolerance = options.toneTolerance ?? 15;
  const mask = new Uint8Array(image.gray.length);
  for (let i = 0; i < mask.length; i += 1) {
    const v = image.gray[i] ?? bg;
    const ink =
      bg > 127
        ? v <= bg - margin && v >= tone - tolerance
        : v >= bg + margin && v <= tone + tolerance;
    mask[i] = ink ? 1 : 0;
  }
  const close = options.closeRadius ?? 0;
  const closed =
    close > 0
      ? morph(
          morph(mask, image.width, image.height, close, false),
          image.width,
          image.height,
          close,
          true,
        )
      : mask;
  const r = options.openRadius ?? 1;
  if (r <= 0) return closed;
  return morph(
    morph(closed, image.width, image.height, r, true),
    image.width,
    image.height,
    r,
    false,
  );
}

function otsu(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of gray) hist[v] = (hist[v] ?? 0) + 1;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * (hist[i] ?? 0);
  let sumB = 0;
  let weightB = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t += 1) {
    weightB += hist[t] ?? 0;
    if (weightB === 0) continue;
    const weightF = total - weightB;
    if (weightF === 0) break;
    sumB += t * (hist[t] ?? 0);
    const between = weightB * weightF * (sumB / weightB - (sum - sumB) / weightF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/** Ink mask (1 = ink); the minority tone is ink, so light-on-dark images read the same. */
export function binarise(image: GrayImage): Uint8Array {
  const threshold = otsu(image.gray);
  const mask = new Uint8Array(image.gray.length);
  let ink = 0;
  for (let i = 0; i < mask.length; i += 1) {
    const dark = (image.gray[i] ?? 255) <= threshold ? 1 : 0;
    mask[i] = dark;
    ink += dark;
  }
  if (ink * 2 > mask.length)
    for (let i = 0; i < mask.length; i += 1) mask[i] = mask[i] === 1 ? 0 : 1;
  return mask;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

type Span = [number, number];

/** Cut the widest span at its emptiest interior column, or merge the closest pair, until `target`. */
function fitCount(spans: Span[], columnInk: readonly number[], target: number): Span[] {
  const out = spans.map((s): Span => [s[0], s[1]]);
  while (out.length > target && out.length > 1) {
    let best = 0;
    for (let i = 1; i < out.length - 1; i += 1) {
      const gap = (k: number): number => (out[k + 1]?.[0] ?? 0) - (out[k]?.[1] ?? 0);
      if (gap(i) < gap(best)) best = i;
    }
    const next = out[best + 1];
    const cur = out[best];
    if (cur === undefined || next === undefined) break;
    out.splice(best, 2, [cur[0], next[1]]);
  }
  while (out.length < target && out.length > 0) {
    let widest = 0;
    out.forEach((s, i) => {
      if (s[1] - s[0] > (out[widest]?.[1] ?? 0) - (out[widest]?.[0] ?? 0)) widest = i;
    });
    const [x0, x1] = out[widest] ?? [0, 0];
    const w = x1 - x0 + 1;
    if (w < 4) break;
    const lo = x0 + Math.floor(w * 0.3);
    const hi = x1 - Math.floor(w * 0.3);
    let cut = Math.floor((x0 + x1) / 2);
    for (let x = lo; x <= hi; x += 1) {
      const better = (columnInk[x] ?? 0) < (columnInk[cut] ?? 0);
      const tie =
        (columnInk[x] ?? 0) === (columnInk[cut] ?? 0) &&
        Math.abs(x - (x0 + x1) / 2) < Math.abs(cut - (x0 + x1) / 2);
      if (better || tie) cut = x;
    }
    out.splice(widest, 1, [x0, cut], [cut + 1, x1]);
  }
  return out;
}

export function segmentGlyphs(
  image: GrayImage,
  mask: Uint8Array,
  options: SegmentationOptions = {},
): Box[] {
  const { width, height } = image;
  const gapInk = options.gapInk ?? 0;
  const minWidth = options.minWidth ?? 2;
  const minInk = options.minInkPixels ?? 6;
  const columnInk = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1)
      columnInk[x] = (columnInk[x] ?? 0) + (mask[y * width + x] ?? 0);
  }
  const boxOf = (x0: number, end: number): Box | null => {
    let y0 = height;
    let y1 = -1;
    let ink = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = x0; x <= end; x += 1) {
        if (mask[y * width + x] === 1) {
          ink += 1;
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
      }
    }
    return end - x0 + 1 >= minWidth && ink >= minInk && y1 >= y0 ? { x0, x1: end, y0, y1 } : null;
  };
  let spans: Span[] = [];
  let start = -1;
  for (let x = 0; x <= width; x += 1) {
    if (x < width && (columnInk[x] ?? 0) > gapInk) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      if (boxOf(start, x - 1) !== null) spans.push([start, x - 1]);
      start = -1;
    }
  }
  if (options.targetCount !== undefined) spans = fitCount(spans, columnInk, options.targetCount);
  return spans.flatMap(([x0, x1]) => boxOf(x0, x1) ?? []);
}

/** The glyph in `box` as GLYPH_ROWS x GLYPH_COLS ink fractions. */
export function glyphFeatures(image: GrayImage, mask: Uint8Array, box: Box): number[] {
  const w = box.x1 - box.x0 + 1;
  const h = box.y1 - box.y0 + 1;
  const out: number[] = [];
  for (let r = 0; r < GLYPH_ROWS; r += 1) {
    const ya = box.y0 + Math.floor((r * h) / GLYPH_ROWS);
    const yb =
      box.y0 +
      Math.max(Math.floor(((r + 1) * h) / GLYPH_ROWS), Math.floor((r * h) / GLYPH_ROWS) + 1);
    for (let c = 0; c < GLYPH_COLS; c += 1) {
      const xa = box.x0 + Math.floor((c * w) / GLYPH_COLS);
      const xb =
        box.x0 +
        Math.max(Math.floor(((c + 1) * w) / GLYPH_COLS), Math.floor((c * w) / GLYPH_COLS) + 1);
      let ink = 0;
      let n = 0;
      for (let y = ya; y < Math.min(yb, box.y1 + 1); y += 1) {
        for (let x = xa; x < Math.min(xb, box.x1 + 1); x += 1) {
          ink += mask[y * image.width + x] ?? 0;
          n += 1;
        }
      }
      out.push(n === 0 ? 0 : ink / n);
    }
  }
  return out;
}

interface InkContext {
  top: number;
  span: number;
}

function inkContext(mask: Uint8Array, width: number): InkContext {
  let top = Infinity;
  let bottom = -1;
  mask.forEach((v, i) => {
    if (v === 1) {
      const y = Math.floor(i / width);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  });
  return { top: bottom < 0 ? 0 : top, span: Math.max(1, bottom - top + 1) };
}

/** Grid cells plus shape cues the stretched grid loses: aspect and vertical position in the text. */
function boxFeatures(image: GrayImage, mask: Uint8Array, box: Box, ctx: InkContext): number[] {
  const w = box.x1 - box.x0 + 1;
  const h = box.y1 - box.y0 + 1;
  const cues = [
    Math.min(w / h, 1.5) / 1.5,
    h / ctx.span,
    (box.y0 - ctx.top) / ctx.span,
    (ctx.top + ctx.span - 1 - box.y1) / ctx.span,
  ];
  return [
    ...glyphFeatures(image, mask, box),
    ...cues.flatMap((c) => new Array<number>(SHAPE_WEIGHT).fill(c)),
  ];
}

function glyphsOf(bytes: Uint8Array, options: SegmentationOptions): number[][] | null {
  const image = decodePng(bytes);
  if (image === null) return null;
  const mask = inkMask(image, options);
  const ctx = inkContext(mask, image.width);
  return segmentGlyphs(image, mask, options).map((box) => boxFeatures(image, mask, box, ctx));
}

/** The tight box of the ink inside columns `x0..x1`, or null when there is none. */
function tightBox(image: GrayImage, mask: Uint8Array, x0: number, x1: number): Box | null {
  let b: Box | null = null;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (mask[y * image.width + x] !== 1) continue;
      b =
        b === null
          ? { x0: x, x1: x, y0: y, y1: y }
          : {
              x0: Math.min(b.x0, x),
              x1: Math.max(b.x1, x),
              y0: Math.min(b.y0, y),
              y1: Math.max(b.y1, y),
            };
    }
  }
  return b;
}

/**
 * Segmentation by recognition: cut candidates are the valleys of the column ink profile (touching
 * glyphs, lines crossing glyphs), and dynamic programming picks the `count` consecutive segments
 * whose best template matches have the lowest total distance.
 */
function searchGlyphs(
  image: GrayImage,
  mask: Uint8Array,
  count: number,
  match: (features: number[]) => { char: string; d: number },
): { text: string; mean: number } | null {
  const { width } = image;
  const ink = new Array<number>(width).fill(0);
  mask.forEach((v, i) => {
    if (v === 1) ink[i % width] = (ink[i % width] ?? 0) + 1;
  });
  const cols = ink.flatMap((v, x) => (v > 0 ? [x] : []));
  const first = cols[0];
  const last = cols[cols.length - 1];
  if (first === undefined || last === undefined) return null;
  const at = (x: number): number => ink[x] ?? 0;
  const bounds = [first];
  for (let x = first + 2; x < last - 1; x += 1) {
    let valley = true;
    for (let k = 1; k <= 3 && valley; k += 1) {
      if (at(x) > at(x - k) || at(x) > at(x + k)) valley = false;
    }
    if (valley && at(x - 1) !== at(x)) bounds.push(x);
  }
  bounds.push(last + 1);
  const ctx = inkContext(mask, width);
  const maxWidth = Math.max(8, Math.ceil(((last - first + 1) * 2.6) / count));
  type Hit = { char: string; d: number };
  const cache = new Map<number, Hit | null>();
  const cost = (i: number, j: number): Hit | null => {
    const key = i * 1000 + j;
    if (cache.has(key)) return cache.get(key) ?? null;
    const x0 = bounds[i] ?? 0;
    const x1 = (bounds[j] ?? 0) - 1;
    const box = x1 - x0 + 1 > maxWidth ? null : tightBox(image, mask, x0, x1);
    let hit: Hit | null = null;
    if (box !== null && box.x1 - box.x0 >= 1) {
      hit = match(boxFeatures(image, mask, box, ctx));
    }
    cache.set(key, hit);
    return hit;
  };
  const n = bounds.length;
  const best: { d: number; prev: number; char: string }[][] = Array.from(
    { length: count + 1 },
    () => Array.from({ length: n }, () => ({ d: Infinity, prev: -1, char: '' })),
  );
  const start = best[0]?.[0];
  if (start !== undefined) start.d = 0;
  for (let k = 1; k <= count; k += 1) {
    for (let j = k; j < n; j += 1) {
      for (let i = k - 1; i < j; i += 1) {
        const from = best[k - 1]?.[i]?.d ?? Infinity;
        if (from === Infinity) continue;
        const hit = cost(i, j);
        if (hit === null) continue;
        const cell = best[k]?.[j];
        if (cell !== undefined && from + hit.d < cell.d) {
          cell.d = from + hit.d;
          cell.prev = i;
          cell.char = hit.char;
        }
      }
    }
  }
  const end = best[count]?.[n - 1];
  if (end === undefined || end.d === Infinity) return null;
  let text = '';
  let j = n - 1;
  for (let k = count; k >= 1; k -= 1) {
    const cell = best[k]?.[j];
    text = (cell?.char ?? '') + text;
    j = cell?.prev ?? 0;
  }
  return { text, mean: end.d / count };
}

/**
 * Build templates from labelled PNG samples. A sample whose glyph count differs from its label's
 * length (touching or broken glyphs) is skipped and reported, never forced.
 */
export function trainGlyphTemplates(
  samples: readonly { image: Uint8Array; label: string }[],
  options: SegmentationOptions = {},
): { templates: GlyphTemplates; used: number; skipped: number } {
  const glyphs: Record<string, number[][]> = {};
  let used = 0;
  let skipped = 0;
  for (const sample of samples) {
    const label = sample.label.trim();
    const features = glyphsOf(sample.image, options);
    if (features === null || features.length !== label.length) {
      skipped += 1;
      continue;
    }
    used += 1;
    Array.from(label).forEach((char, i) => {
      const vector = features[i];
      if (vector !== undefined) (glyphs[char] ??= []).push(vector);
    });
  }
  const templates: GlyphTemplates = { cols: GLYPH_COLS, rows: GLYPH_ROWS, glyphs };
  return { templates, used, skipped };
}

export interface TemplateOcrOptions extends SegmentationOptions {
  /** Accepted glyph counts; anything else is unreadable. Default 4 to 8 (eCourts). */
  minLength?: number;
  maxLength?: number;
}

const distance = (a: readonly number[], b: readonly number[]): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return sum / a.length;
};

/** The best-matching character: a class scores as the mean of its two nearest templates. */
function nearestIn(
  glyphs: Record<string, number[][]>,
  vector: readonly number[],
): { char: string; d: number } {
  let bestChar = '';
  let best = Infinity;
  for (const [char, vectors] of Object.entries(glyphs)) {
    // One odd exemplar cannot win alone: the two nearest templates of a class are averaged.
    let lo = Infinity;
    let lo2 = Infinity;
    for (const template of vectors) {
      const d = distance(vector, template);
      if (d < lo) {
        lo2 = lo;
        lo = d;
      } else if (d < lo2) lo2 = d;
    }
    const score = lo2 === Infinity ? lo : (lo + lo2) / 2;
    if (score < best) {
      best = score;
      bestChar = char;
    }
  }
  return { char: bestChar, d: best };
}

/** The OCR engine over trained templates. Confidence is one minus the mean glyph distance. */
export function createTemplateOcrEngine(
  templates: GlyphTemplates,
  options: TemplateOcrOptions = {},
): OcrEngine {
  const min = options.minLength ?? 4;
  const max = options.maxLength ?? 8;
  const entries = Object.entries(templates.glyphs);
  const nearest = (vector: readonly number[]): { char: string; d: number } =>
    nearestIn(templates.glyphs, vector);
  // A distance of 0.5 (half the grid wrong) is no match at all.
  const confidenceOf = (mean: number): number => Math.max(0, 1 - mean / 0.5);
  return {
    recognize(image) {
      if (entries.length === 0 || templates.cols !== GLYPH_COLS || templates.rows !== GLYPH_ROWS) {
        return Promise.resolve(null);
      }
      if (options.targetCount !== undefined && options.searchCuts === true) {
        const decoded = decodePng(image);
        if (decoded === null) return Promise.resolve(null);
        const found = searchGlyphs(
          decoded,
          inkMask(decoded, options),
          options.targetCount,
          nearest,
        );
        return Promise.resolve(
          found === null ? null : { text: found.text, confidence: confidenceOf(found.mean) },
        );
      }
      const features = glyphsOf(image, options);
      if (features === null || features.length < min || features.length > max) {
        return Promise.resolve(null);
      }
      let text = '';
      let total = 0;
      for (const vector of features) {
        const hit = nearest(vector);
        text += hit.char;
        total += hit.d;
      }
      return Promise.resolve({ text, confidence: confidenceOf(total / features.length) });
    },
  };
}
