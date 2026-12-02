// R12 evaluation on real imported judgments (#1033): scores the corpus redaction rules (#892) over a
// hand-labelled set. Same measures as `packages/intelligence/src/corpus/redact/eval.ts`, with one
// difference: names are matched after collapsing whitespace and lowercasing (both the labels and the
// text), because the imported PDF text keeps the report's irregular spacing.
//
// usage: node run-eval.mjs <labelled.json> <redact-src-dir> [details.json]
// <labelled.json> is [{ id, pages: string[], persons: string[], keep: string[] }]. It is not committed:
// it holds the real names of litigants. <redact-src-dir> holds redact.ts, version.ts and their imports.
import { readFileSync, writeFileSync } from 'node:fs';

const [, , dataPath, srcDir, detailsPath] = process.argv;
const { redactJudgment } = await import(`${srcDir}/redact.ts`);
const { REDACTION_VERSION } = await import(`${srcDir}/version.ts`);
const norm = (s) => s.replace(/\s+/g, ' ').toLowerCase().trim();
const mask = (s) =>
  s
    .split(/\s+/)
    .map((w) => `${w.slice(0, 1)}${'*'.repeat(Math.max(0, w.length - 1))}`)
    .join(' ');

const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const r = {
  judgments: data.length,
  personMentions: 0,
  personsLeaked: 0,
  keepMentions: 0,
  keepLost: 0,
  leakedInBody: 0,
  invalidLabels: 0,
  perJudgment: [],
};
const details = [];
for (const j of data) {
  const input = norm(j.pages.join('\n'));
  const out = redactJudgment({ pages: j.pages.map((text, i) => ({ pageNo: i + 1, text })) });
  const text = norm(out.pages.map((p) => p.text).join('\n'));
  const row = { id: j.id, persons: 0, leaked: 0, keep: 0, lost: 0, invalid: 0 };
  for (const p of j.persons) {
    if (!input.includes(norm(p))) {
      row.invalid += 1;
      r.invalidLabels += 1;
      details.push({ id: j.id, kind: 'invalid-person-label', label: p });
      continue;
    }
    row.persons += 1;
    r.personMentions += 1;
    if (text.includes(norm(p))) {
      row.leaked += 1;
      r.personsLeaked += 1;
      // Does it survive only in the case header (before the jurisdiction line), or also in the body?
      const cut = text.indexOf('jurisdiction');
      const inBody = cut >= 0 && text.slice(cut).includes(norm(p));
      if (inBody) r.leakedInBody = (r.leakedInBody ?? 0) + 1;
      details.push({ id: j.id, kind: 'person-survived', label: p, masked: mask(p), inBody });
    }
  }
  for (const k of j.keep) {
    if (!input.includes(norm(k))) {
      row.invalid += 1;
      r.invalidLabels += 1;
      details.push({ id: j.id, kind: 'invalid-keep-label', label: k });
      continue;
    }
    row.keep += 1;
    r.keepMentions += 1;
    if (!text.includes(norm(k))) {
      row.lost += 1;
      r.keepLost += 1;
      details.push({ id: j.id, kind: 'kept-text-redacted', label: k, masked: mask(k) });
    }
  }
  r.perJudgment.push(row);
}
r.recall = r.personMentions === 0 ? 1 : 1 - r.personsLeaked / r.personMentions;
r.overRedaction = r.keepMentions === 0 ? 0 : r.keepLost / r.keepMentions;
r.redactionVersion = REDACTION_VERSION;
if (detailsPath) writeFileSync(detailsPath, JSON.stringify(details, null, 1));
// The summary and the masked failure list are safe to share: no unmasked name is printed.
console.log(
  JSON.stringify({ ...r, failures: details.filter((d) => d.masked).map(({ id, kind, masked }) => ({ id, kind, masked })) }, null, 1),
);
