// Legal NER by role (#892, D-053): finds the persons of a judgment (parties, witnesses, relatives and
// other persons) with rules over the cause title and the wording of the text, and the names that
// stay (judges and advocates). Pure and deterministic; low-confidence spans go to the gateway hook.
import {
  anyOf,
  HONORIFIC,
  isInstitution,
  isSafeToken,
  NAME,
  PARTY_ROLES,
  trimName,
  tokensOf,
  ci,
} from './names.ts';

export type PersonRole =
  | 'petitioner'
  | 'appellant'
  | 'respondent'
  | 'accused'
  | 'complainant'
  | 'victim'
  | 'witness'
  | 'relative'
  | 'other';

export interface Entity {
  names: string[];
  tokens: Set<string>;
  role: PersonRole;
  /** For a relative: the role word or the entity the relation is to. */
  holder?: Entity | PersonRole | undefined;
  relation?: string | undefined;
  label: string;
  /** Found by the cue-free sweep: replaced as written, never by a lone token. */
  exact?: boolean | undefined;
}

const ROLE_OF: Record<string, PersonRole> = {
  petitioner: 'petitioner',
  applicant: 'petitioner',
  plaintiff: 'petitioner',
  appellant: 'appellant',
  respondent: 'respondent',
  defendant: 'respondent',
  accused: 'accused',
  complainant: 'complainant',
  informant: 'complainant',
  victim: 'victim',
  prosecutrix: 'victim',
  survivor: 'victim',
  witness: 'witness',
};
const PRIORITY: Record<PersonRole, number> = {
  petitioner: 1,
  appellant: 1,
  respondent: 1,
  accused: 1,
  complainant: 1,
  victim: 1,
  relative: 2,
  witness: 3,
  other: 4,
};
const RELATIONS = [
  'wife',
  'husband',
  'son',
  'daughter',
  'father',
  'mother',
  'brother',
  'sister',
  'father-in-law',
  'mother-in-law',
];
const PARENTAGE: Record<string, string> = {
  's/o': 'parent',
  'd/o': 'parent',
  'son of': 'parent',
  'daughter of': 'parent',
  'w/o': 'husband',
  'wife of': 'husband',
  'h/o': 'wife',
  'husband of': 'wife',
};

const ROLE_WORD = anyOf(PARTY_ROLES);
const REL_WORD = anyOf(RELATIONS);
const PARENT_WORD =
  '(?:[Ss]\\/[Oo]|[Dd]\\/[Oo]|[Ww]\\/[Oo]|[Hh]\\/[Oo]|[Ss]on of|[Dd]aughter of|[Ww]ife of|[Hh]usband of)';
const OPT_HON = `(?:${HONORIFIC}\\s+)?`;

const APPEARANCE_RE = new RegExp(
  `\\b(?:Advs?\\.?|${ci('advocates')}|${ci('advocate')})(?![a-z])|\\b${ci('for')}\\s+(?:${ci('the')}\\s+)?${ROLE_WORD}s?\\b`,
);
const FOR_PARTY_RE = new RegExp(
  `\\b${ci('for')}\\s+(?:${ci('the')}\\s+)?${ROLE_WORD}s?(?:\\s*\\(s\\))?.*$`,
);
const APPEARANCE_SPLIT_RE = new RegExp(
  `\\s*(?:[,;&]|\\band\\b|\\bwith\\b|\\b(?:Sr\\.?\\s*)?Advs?\\.?|\\b${ci('advocates?')}\\b|\\bSr\\.|\\bSenior\\b|\\bAOR\\b|\\(\\s*[^)]*\\))\\s*`,
);

const roleOf = (word: string): PersonRole => ROLE_OF[word.toLowerCase()] ?? 'other';

// Real-layout name words: "Tobuzafo", "H.N.", "Onom."; the name runs of an appearance list (#1227).
const LIST_WORD = String.raw`(?:(?:[A-Z]\.){1,4}|[A-Z][a-z]{2,}\.?)`;
const LIST_HONORIFIC =
  /^(?:Smt|Shri|Sri|Mr|Mrs|Ms|Miss|Dr|Kum|Sr|Adv|Advs|Advocate|Advocates|AOR|Senior)\.?$/;
const LIST_TAIL_RE = /\(?\bfor\b(?:\s+(?:the\s+)?[A-Za-z-]{0,14})?\.?\s*$/;

const isListWord = (w: string): boolean =>
  new RegExp(`^${LIST_WORD}$`).test(w) && !LIST_HONORIFIC.test(w);

/** Name runs of a line: consecutive name words, split at punctuation, "and" and designations. */
function nameRuns(line: string): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.some((w) => /[a-z]{3,}/.test(w))) out.push(run.join(' ').replace(/\.$/, ''));
    run = [];
  };
  for (const tok of line.replace(/\s+/g, ' ').split(' ')) {
    const bare = tok.replace(/[,;:)(&'"‘’“”]+$/g, '').replace(/^[,;:)(&'"‘’“”]+/, '');
    const lw = bare.replace(/\.$/, '').toLowerCase();
    if (bare === '' || !isListWord(bare) || NOT_NAME.has(lw)) {
      flush();
      continue;
    }
    run.push(bare);
    if (/[,;:)]$/.test(tok)) flush();
  }
  flush();
  return out;
}

/**
 * Counsel named on appearance lines of real judgments: lists of names ("A.B. Rao, Ms. C. Iyer and
 * D. Nair for the") that end in "for (the) ...", or that consist of nothing but names (#1227).
 */
function counselListNames(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    if (raw.length > 400) continue;
    let line = raw
      .trim()
      .replace(/^[A-H]\s{2,}(?=[A-Z])/, '')
      .replace(/\s+['’]?[a-z]{1,3}-?$/, '');
    const tail = LIST_TAIL_RE.exec(line);
    const cued = tail !== null;
    if (cued) line = line.slice(0, tail.index);
    line = line
      .replace(/[,;]+[-–~]*/g, ', ')
      .replace(/\(\s*for\s+/g, ', ')
      .replace(/'[A-Za-z ]{2,20}'/g, ',');
    // Only a name list: no lower-case words but "and", no all-caps words, no digits.
    const words = line
      .replace(/[,;&()\-–.'’"]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w !== '');
    if (words.length === 0) continue;
    const listLike = words.every(
      (w) => w === 'and' || LIST_HONORIFIC.test(w) || /^(?:[A-Z]{1,4}|[A-Z][a-z]{2,})$/.test(w),
    );
    if (!listLike) continue;
    const runs = nameRuns(line);
    const seps = (line.match(/,|;|\band\b/g) ?? []).length;
    if (runs.length === 0 || (!cued && (runs.length < 3 || seps < 2))) continue;
    out.push(...runs);
  }
  return out;
}

/** Judges and advocates: names that are kept, never redacted. */
export function collectKept(text: string, bench: readonly string[]): string[] {
  const kept = new Set<string>(bench.map((b) => b.trim()).filter((b) => b !== ''));
  const add = (raw: string | undefined) => {
    const n = raw === undefined ? null : trimName(raw);
    if (n !== null) kept.add(n);
  };
  const desig = `(?:learned\\s+)?(?:[A-H]\\s+)?(?:${anyOf(['senior', 'additional', 'standing', 'government', 'state', 'public', 'special', 'assistant', 'deputy', 'central', 'high', 'court'])}\\s+)*${anyOf(['advocate', 'counsel', 'pleader', 'prosecutor', 'general', 'solicitor'])}`;
  const patterns = [
    new RegExp(`\\b(?:Justice|JUSTICE|Judge|JUDGE)\\s+(?:${HONORIFIC}\\s+)?(${NAME})`, 'g'),
    new RegExp(`${OPT_HON}(${NAME})\\s*,?\\s*(?:the\\s+)?${desig}`, 'g'),
    new RegExp(`${desig}\\s+(?:for\\s+(?:the\\s+)?\\w+\\s*,?\\s*)?${OPT_HON}(${NAME})`, 'g'),
    new RegExp(`\\b${HONORIFIC}\\s+(${NAME})\\s+for\\s+(?:the\\s+)?${ROLE_WORD}`, 'g'),
    // Bench lines and signature blocks: "Abhay Rao, J." and "J.\n(Abhay Rao)" (#1227).
    new RegExp(`(${NAME})\\s*,\\s*(?:C\\.?J\\.?I?|J{1,2})\\.(?![A-Za-z])`, 'g'),
    new RegExp(`\\bJ{1,2}\\.[ \\t]*\\n[ \\t]*\\(\\s*(${NAME})\\s*\\)`, 'g'),
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) add(m[1]);
  // Appearance lines: "Mr. A. Rao, Sr. Adv., Ms. B. Iyer, Advs. for the Appellant" (#1227).
  for (const line of text.split('\n')) {
    if (line.length > 600 || !APPEARANCE_RE.test(line)) continue;
    for (const piece of line.replace(FOR_PARTY_RE, '').split(APPEARANCE_SPLIT_RE)) {
      const m = new RegExp(`^${OPT_HON}(${NAME})$`).exec(piece.trim());
      if (m !== null) add(m[1]);
    }
  }
  for (const n of counselListNames(text)) add(n);
  // Statutes, courts and other bodies named in real layouts, places people are taken to, officers
  // named by post in a caps title, and bench pairs printed in capitals (#1227).
  const T = String.raw`[A-Z][A-Za-z'’-]+`;
  const bodies = [
    new RegExp(
      String.raw`(?<![\p{L}\p{N}])((?:${T}[ \t]+(?:of[ \t]+)?){0,5}${T}\s+(?:of\s+)?(?:Act|High[ \t]+Court|Tribunal|Police|College|Tax|Hospital|Department|Commission))(?![\p{L}\p{N}])`,
      'gu',
    ),
    new RegExp(String.raw`\bof\s+the\s+((?:[A-Z][a-z]{2,}\s+){3,6}[A-Z][a-z]{2,})`, 'g'),
    new RegExp(
      String.raw`\b(?:taken|admitted|shifted|referred|rushed)\s+to\s+(?:the\s+)?(${T}(?:\s+${T}){0,3})`,
      'g',
    ),
    /\b(?:OFFICER|COLLECTOR|COMMISSIONER|SUPERINTENDENT|INSPECTOR|MAGISTRATE|SECRETARY|DIRECTOR|REGISTRAR)\s*,\s+((?:[A-Z]{3,}[ \t]+){0,3}[A-Z]{3,})/g,
    /^(?:[A-H][ \t]+)?((?:[A-Z]{3,}[ \t]+){2,}[A-Z]{3,}[ \t]+[A-Z]\.[ \t]+[A-Z]{3,})[ \t]*$/gm,
  ];
  for (const re of bodies) {
    for (const m of text.matchAll(re)) {
      const g = m[1] ?? '';
      if (bodies.indexOf(re) < 3) kept.add(g.replace(/\s+/g, ' '));
      else add(g.replace(/\s+/g, ' '));
      if (re === bodies[4]) for (const part of g.split(/[ \t]+(?=[A-Z]\.)/)) add(part);
    }
  }
  // Companies and other bodies keep their names even where a word in them is also a person's name.
  const body =
    /\b(?:M\/s\.?\s+)?((?:[A-Z][\w&.'-]*[ \t]+){1,6}(?:Private[ \t]+Limited|Pvt\.?[ \t]+Ltd\.?|Limited|Ltd\.?|Bank|Corporation|Company|Industries|Enterprises|Association|Society|Trust))\b/g;
  for (const m of text.matchAll(body)) {
    const raw = (m[1] ?? '').replace(/^(?:Sri|Shri|Smt|Mr|Mrs|Ms|Dr)\.?\s+/, '');
    kept.add(m[1] ?? raw);
    kept.add(raw);
  }
  return [...kept].filter((k) => k !== '');
}

const ABOVE_ALL = (a: Entity, b: PersonRole): boolean => PRIORITY[b] < PRIORITY[a.role];

class Registry {
  readonly entities: Entity[] = [];
  private readonly keptKeys: string[][];
  constructor(kept: readonly string[]) {
    this.keptKeys = kept.map(tokensOf);
  }

  isKept(name: string): boolean {
    const t = tokensOf(name);
    return this.keptKeys.some((k) => t.every((x) => k.includes(x)));
  }

  find(name: string): Entity | undefined {
    const t = tokensOf(name);
    if (t.length === 0) return undefined;
    return this.entities.find((e) => {
      const et = [...e.tokens];
      return t.every((x) => e.tokens.has(x)) || et.every((x) => t.includes(x));
    });
  }

  add(
    raw: string | undefined,
    role: PersonRole,
    holder?: Entity | PersonRole,
    relation?: string,
  ): Entity | undefined {
    const name =
      raw === undefined ? null : trimName(raw.replace(new RegExp(`^${HONORIFIC}\\s+`), ''));
    if (name === null || this.isKept(name)) return undefined;
    const known = this.find(name);
    if (known !== undefined) {
      if (!known.names.includes(name)) known.names.push(name);
      for (const t of tokensOf(name)) known.tokens.add(t);
      if (ABOVE_ALL(known, role)) {
        known.role = role;
        known.holder = holder;
        known.relation = relation;
      }
      return known;
    }
    const entity: Entity = {
      names: [name],
      tokens: new Set(tokensOf(name)),
      role,
      holder,
      relation,
      label: '',
    };
    this.entities.push(entity);
    return entity;
  }
}

/** The title-block lines: `RAMESH KUMAR S/O LATE RAJU ... PETITIONER`. */
function readTitleBlock(registry: Registry, firstPage: string): void {
  const roleEnd = new RegExp(
    `^\\s*(?:\\d+[.)]\\s*)?(.+?)[\\s.…,;:-]*\\(?\\s*(?:the\\s+)?(${ROLE_WORD})s?\\b\\s*(?:No\\.?\\s*\\d+)?\\)?[\\s.]*$`,
  );
  for (const line of firstPage.split('\n').slice(0, 80)) {
    if (line.length > 240) continue;
    const m = roleEnd.exec(line.replace(/^\s*(?:between|and)\s*:?\s*/i, ''));
    if (m === null) continue;
    const parts = (m[1] ?? '').split(new RegExp(`\\s*(${PARENT_WORD})\\.?\\s*`));
    const mainRaw = (parts[0] ?? '').replace(/,?\s*(?:aged|R\/o|resident).*$/i, '');
    if (!new RegExp(`^${OPT_HON}${NAME}$`).test(mainRaw.trim())) continue;
    const owner = registry.add(mainRaw, roleOf(m[2] ?? ''));
    for (let i = 1; i + 1 < parts.length && owner !== undefined; i += 2) {
      const rel = PARENTAGE[(parts[i] ?? '').toLowerCase().replace(/\s+/g, ' ')] ?? 'parent';
      const chunk = (parts[i + 1] ?? '')
        .replace(/^(?:late\s+)/i, '')
        .split(/,|\baged\b|R\/o|resident/i)[0];
      registry.add(chunk?.replace(new RegExp(`^${HONORIFIC}\\s+`), ''), 'relative', owner, rel);
    }
  }
}

// Capitalised words that are not part of a person's name; the cue-free sweep splits at them.
const NOT_NAME = new Set(
  `thereafter however subsequently meanwhile accordingly hence thus therefore further moreover
  according considering having admittedly initially finally notably both such since after before when
  while where there these those their this that then also but and for with from upon under over
  section sections article articles rule rules order orders act code court courts high supreme india
  indian penal criminal civil procedure evidence constitution bench judge justice judges hon honble
  state union government govt appeal appeals petition petitions special leave special writ suit
  magistrate sessions district sub police station bureau commission tribunal village taluk tehsil city
  town road street nagar colony ward plot survey number no nos house bank company limited trust society
  board department ministry officer inspector constable sub-inspector registrar collector commissioner
  january february march april may june july august september october november december monday tuesday
  wednesday thursday friday saturday sunday paragraph para clause schedule chapter part annexure exhibit
  reportable non-reportable versus judgment reasons issue issues facts background held held,
  petitioner respondent appellant accused complainant victim witness plaintiff defendant applicant
  learned counsel advocate senior additional standing public prosecutor general solicitor central
  national international council university school college hospital temple church mosque panchayat
  municipal corporation authority authorities committee forum insurance life general india's
  karnataka maharashtra delhi madras bombay calcutta kerala gujarat punjab haryana rajasthan bihar
  telangana andhra pradesh uttar odisha assam bengal tamil nadu madhya chhattisgarh jharkhand uttarakhand
  himachal kashmir jammu goa tripura manipur meghalaya mizoram nagaland sikkim chandigarh allahabad
  patna gauhati jabalpur lucknow nagpur aurangabad hyderabad bangalore bengaluru mumbai chennai kolkata
  pune ahmedabad jaipur bhopal indore ranchi dehradun shimla
  prosecution defence defense investigating authority highways national securities appellate
  insurance railways railway airport airports airlines`.split(/\s+/),
);
const STATUTE_WORDS = new Set([
  'act',
  'code',
  'rules',
  'regulations',
  'ordinance',
  'constitution',
  'court',
  'tribunal',
  'bench',
  'commission',
]);
const STATUTE_TAIL_RE =
  /[ \t]+(?:Act|Code|Rules|Regulations|Ordinance|Constitution|Court|Tribunal|Bench|Commission|Bank|Limited|Ltd)\b/y;
const SWEEP_WORD = String.raw`(?:[A-Z]\.|[A-Z][a-z]{2,})`;

/** Capitalised name-shaped runs with no cue word: `Rajesh Khanna`, `K. Venkatesh`. */
function sweepNames(text: string): string[] {
  const out: string[] = [];
  const seq = new RegExp(
    `(?<![\\p{L}\\p{N}'’.-])${SWEEP_WORD}(?:[ \\t]+${SWEEP_WORD}){1,3}(?![\\p{L}\\p{N}])`,
    'gu',
  );
  for (const m of text.matchAll(seq)) {
    let run: string[] = [];
    const flush = (last = false) => {
      const full = run.filter((w) => !w.endsWith('.'));
      STATUTE_TAIL_RE.lastIndex = m.index + m[0].length;
      if (last && STATUTE_TAIL_RE.test(text)) {
        run = [];
        return;
      }
      const initials = run.length - full.length;
      if (full.length >= 1 && run.length >= 2 && (full.length >= 2 || initials >= 1)) {
        const name = run.join(' ');
        if (!isInstitution(name)) out.push(name);
      }
      run = [];
    };
    for (const w of m[0].split(/[ \t]+/)) {
      const lw = w.toLowerCase();
      const stop = NOT_NAME.has(lw) || (!isSafeToken(lw) && lw !== 'devi' && lw !== 'bin');
      if (!w.endsWith('.') && stop) {
        // "Hindu Marriage Act": the words before a statute or body word are its title, not a name.
        if (STATUTE_WORDS.has(lw)) run = [];
        else flush();
      } else run.push(w);
    }
    flush(true);
  }
  return out;
}

/** A capitalised word that can be (part of) a person's name. */
const nameWord = (w: string): boolean => {
  const lw = w.toLowerCase();
  return /^[A-Z][a-z]{2,}$/.test(w) && !NOT_NAME.has(lw) && isSafeToken(lw);
};
const CUE_WORD = String.raw`[A-Z][a-z]{2,}`;
const AFTER_CUE = anyOf([
  'widow',
  'widower',
  'deceased',
  'told',
  'deposed',
  'testified',
  'narrated',
  ...PARTY_ROLES,
]);

/**
 * Names next to a cue word with no honorific: "Hemant Bhatia accused", "Kamla widow of ...",
 * "through Revathi" (#1227). Walks back from the cue over name-shaped words only.
 */
function cueNames(text: string): string[] {
  const out: string[] = [];
  const before = new RegExp(
    `(?<![\\p{L}\\p{N}'’.-])(${CUE_WORD}(?:[ \\t]+${CUE_WORD}){0,2})[ \\t]+${AFTER_CUE}s?\\b`,
    'gu',
  );
  for (const m of text.matchAll(before)) {
    const words = (m[1] ?? '').split(/[ \t]+/);
    const run: string[] = [];
    for (let i = words.length - 1; i >= 0; i--) {
      const w = words[i] ?? '';
      if (!nameWord(w)) break;
      run.unshift(w);
    }
    if (run.length > 0) out.push(run.join(' '));
  }
  const through = new RegExp(`\\bthrough[ \\t]+(${CUE_WORD})(?![\\p{L}\\p{N}])`, 'gu');
  for (const m of text.matchAll(through)) if (nameWord(m[1] ?? '')) out.push(m[1] ?? '');
  return out;
}

/** A name run of up to `max` words with designations and non-name words trimmed off both ends. */
function cleanRun(raw: string): string | null {
  const words = raw.replace(/\s+/g, ' ').trim().split(' ');
  const bad = (w: string): boolean => {
    const lw = w.replace(/\.$/, '').toLowerCase();
    return !/[.]$/.test(w) && (NOT_NAME.has(lw) || !isSafeToken(lw));
  };
  while (words.length > 0 && bad(words[0] ?? '')) words.shift();
  while (words.length > 0 && bad(words.at(-1) ?? '')) words.pop();
  const name = words.join(' ');
  return name.replace(/[^A-Za-z]/g, '').length >= 3 ? name : null;
}

const RUN_WORDS = String.raw`${LIST_WORD}(?:[ \t]+${LIST_WORD}){0,2}`;
const WITNESS_TAG = String.raw`\(\s*(?:PW|DW|CW)\b`;
const PERSON_CUE = anyOf([
  'widow',
  'widower',
  'deceased',
  'wife',
  'husband',
  'accused',
  'complainant',
  'victim',
  'witness',
  'informant',
  'petitioner',
  'respondent',
  'appellant',
]);

/**
 * Real-layout persons that carry no honorific: "Sehofahe (PW-7)", "PW-6 (Farizifuvi)",
 * "accused No.1-Igori Ubugi", "his widow Amapulabuh", "A-3 (B.A. Onodovu)", "X @ Y" (#1227).
 */
function layoutNames(text: string): string[] {
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const n = raw === undefined ? null : cleanRun(raw);
    if (n !== null) out.push(n);
  };
  // Name before a witness tag, optionally with an alias: "Igina (PW-3)", "(H.K. X @ Livi) ".
  for (const m of text.matchAll(new RegExp(`(${RUN_WORDS})[ \\t]*${WITNESS_TAG}`, 'g'))) push(m[1]);
  // Name inside the brackets after the tag, and "@" aliases: "PW-6 (Farizifuvi)".
  for (const m of text.matchAll(/\b(?:PW|DW|CW)[- ]?\d+\s*\(\s*([^()\n]{3,60}?)\s*\)/g)) {
    for (const part of (m[1] ?? '').split('@')) push(part);
  }
  // "No.1-Name", "complainant-Name", "wife-Name", "deceased Name", "widow Name".
  for (const m of text.matchAll(
    new RegExp(
      `(?:\\bNo\\.?\\s*\\d+\\s*[-–]|\\b${PERSON_CUE}(?:\\s+No\\.?\\s*\\d+)?\\s*[-–]\\s*|\\b(?:widow|widower|deceased)\\s+)(${RUN_WORDS})`,
      'g',
    ),
  )) {
    push(m[1]);
  }
  // "husband of A-3 (B.A. Onodovu)".
  for (const m of text.matchAll(/\b(?:A|R)-?\d+\s*\(\s*([^()\n]{3,40}?)\s*\)/g)) push(m[1]);
  // "X and Y. They ..." / "X and Y. Both".
  for (const m of text.matchAll(
    new RegExp(`(${LIST_WORD})\\s+and\\s+(${LIST_WORD})[.,]?\\s+(?:They|Both)\\b`, 'g'),
  )) {
    push(m[1]);
    push(m[2]);
  }
  return out;
}

const CAPS_WORD = String.raw`(?:(?:[A-Z]\.){1,4}|[A-Z]{3,})`;
const CAPS_HON = /^(?:SHRI|SMT|SRI|DR\.?|MR\.?|MRS\.?|MS\.?|KUM\.?)\s+/;
const CAPS_TAIL = /\s+(?:(?:AND|&)\s+)?(?:ORS|ANR|OTHERS|ETC)\.?\s*$/;

/** Party names printed in capitals in the cause title: "SHRI X Y AND ORS.", "F.S. NETEHOPIF". */
function capsTitleNames(firstPage: string): string[] {
  const out: string[] = [];
  const lines = firstPage
    .split('\n')
    .slice(0, 60)
    .map((l) => l.trim());
  lines.forEach((line, i) => {
    let l = line.replace(/\s+/g, ' ').replace(/^[A-H]\s+(?=[A-Z]{2}|[A-Z]\.)/, '');
    const near = [lines[i - 1], lines[i + 1]].some((x) => /^(?:v\.?|vs\.?|versus)$/i.test(x ?? ''));
    l = l.replace(/\s*[^A-Z.\s'’&-].*$/, '').trim();
    const hon = CAPS_HON.test(l);
    l = l.replace(CAPS_HON, '');
    const tail = CAPS_TAIL.test(l);
    l = l.replace(CAPS_TAIL, '').trim();
    const words = l.split(' ');
    if (words.length === 0 || words.length > 5) return;
    if (!words.every((w) => new RegExp(`^${CAPS_WORD}$`).test(w))) return;
    const initials = words.some((w) => w.includes('.'));
    if (!(hon || tail || near || (initials && words.length >= 2))) return;
    const lw = words.map((w) => w.toLowerCase().replace(/\./g, ''));
    if (lw.some((w) => !w.includes('.') && w.length >= 3 && (NOT_NAME.has(w) || !isSafeToken(w))))
      return;
    const name = words
      .map((w) => (w.includes('.') ? w : w.charAt(0) + w.slice(1).toLowerCase()))
      .join(' ');
    if (!isInstitution(name)) out.push(name);
  });
  return out;
}

export interface CollectOptions {
  bench: readonly string[];
  /** Parties read from the published title; persons whatever the judgment's category. */
  titleParties?: readonly { name: string; role: PersonRole }[];
  sensitive: boolean;
  extraNames: readonly string[];
}

/** Persons and kept names of one judgment, from its page texts. */
export function collectEntities(
  pages: readonly string[],
  opts: CollectOptions,
): { entities: Entity[]; kept: string[] } {
  const text = pages.join('\n');
  const kept = collectKept(text, opts.bench);
  const reg = new Registry(kept);

  readTitleBlock(reg, pages[0] ?? '');

  for (const m of text.matchAll(
    new RegExp(
      `(${NAME})\\s*\\(\\s*(?:hereinafter|herein\\s+after)\\s+(?:referred\\s+to\\s+as\\s+)?(?:the\\s+)?['"“‘]*(${ROLE_WORD})`,
      'g',
    ),
  )) {
    reg.add(m[1], roleOf(m[2] ?? ''));
  }

  // "X, wife of the Complainant" / "X, the son of Y"
  for (const m of text.matchAll(
    new RegExp(
      `${OPT_HON}(${NAME})\\s*,\\s*(?:the\\s+)?(${REL_WORD})\\s+of\\s+(?:the\\s+)?(?:(${ROLE_WORD})\\b|${OPT_HON}(${NAME}))`,
      'g',
    ),
  )) {
    const holder =
      m[3] !== undefined
        ? roleOf(m[3])
        : m[4] === undefined
          ? undefined
          : (reg.add(m[4], 'other') ?? undefined);
    reg.add(m[1], 'relative', holder, (m[2] ?? '').toLowerCase());
  }
  // "the Complainant's wife Smt. X"
  for (const m of text.matchAll(
    new RegExp(
      `(?:the\\s+)?(${ROLE_WORD})['’]s\\s+(${REL_WORD})\\s*,?\\s*${OPT_HON}(${NAME})`,
      'g',
    ),
  )) {
    reg.add(m[3], 'relative', roleOf(m[1] ?? ''), (m[2] ?? '').toLowerCase());
  }
  // "X S/o Y", "X wife of Y"
  for (const m of text.matchAll(
    new RegExp(
      `${OPT_HON}(${NAME})\\s*,?\\s*(${PARENT_WORD})\\s*(?:[Ll]ate\\s+)?${OPT_HON}(${NAME})`,
      'g',
    ),
  )) {
    const owner = reg.add(m[1], 'other');
    const rel = PARENTAGE[(m[2] ?? '').toLowerCase().replace(/\s+/g, ' ')] ?? 'parent';
    reg.add(m[3], 'relative', owner, rel);
  }

  // "his wife Anitha Khan", "the father Rajesh"
  for (const m of text.matchAll(
    new RegExp(
      `\\b(?:${ci('his')}|${ci('her')}|${ci('their')}|${ci('the')})\\s+(${REL_WORD})\\s*,?\\s*${OPT_HON}(${NAME})`,
      'g',
    ),
  )) {
    reg.add(m[2], 'relative', undefined, (m[1] ?? '').toLowerCase());
  }

  // "the accused Ramesh", "Petitioner No. 2 Smt. Lakshmi"
  for (const m of text.matchAll(
    new RegExp(
      `(?:\\bthe\\s+|\\bThe\\s+)?\\b(${ROLE_WORD})(?:\\s+No\\.?\\s*\\d+)?\\s*,?\\s*(?:(?:namely|named|by\\s+name)\\s+)?${OPT_HON}(${NAME})`,
      'g',
    ),
  )) {
    reg.add(m[2], roleOf(m[1] ?? ''));
  }

  // "PW-1 Ramesh", "witness Ramesh"
  for (const m of text.matchAll(
    new RegExp(
      `(?:\\b(?:PW|DW|CW)[- ]?\\d+|\\b${ci('witness')}(?:es)?)\\s*[:,-]?\\s*${OPT_HON}(${NAME})`,
      'g',
    ),
  )) {
    reg.add(m[1], 'witness');
  }

  if (opts.sensitive) {
    for (const m of text.matchAll(
      new RegExp(
        `\\b(?:${ci('minor')}|${ci('child')})\\s+(?:${anyOf(['girl', 'boy', 'daughter', 'son'])}\\s*,?\\s*)?${OPT_HON}(${NAME})`,
        'g',
      ),
    )) {
      reg.add(m[1], 'victim');
    }
  }

  for (const m of text.matchAll(new RegExp(`\\b${HONORIFIC}\\s+(${NAME})`, 'g'))) {
    reg.add(m[1], 'other');
  }
  // Names of the cause title, for every judgment (#1227).
  for (const p of opts.titleParties ?? []) reg.add(p.name, p.role);
  for (const n of cueNames(text)) reg.add(n, 'other');
  for (const n of layoutNames(text)) reg.add(n, 'other');
  for (const n of capsTitleNames(pages[0] ?? '')) reg.add(n, 'other');
  for (const n of sweepNames(text)) {
    const before = reg.entities.length;
    const e = reg.add(n, 'other');
    if (e !== undefined && reg.entities.length > before) e.exact = true;
  }
  for (const n of opts.extraNames) reg.add(n, 'other');

  assignLabels(reg.entities);
  return { entities: reg.entities, kept };
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Role placeholders: stable within a judgment, in order of first appearance. */
function assignLabels(entities: Entity[]): void {
  const count = (role: PersonRole) => entities.filter((e) => e.role === role).length;
  const seen = new Map<PersonRole, number>();
  for (const e of entities) {
    if (e.role === 'relative') continue;
    const n = (seen.get(e.role) ?? 0) + 1;
    seen.set(e.role, n);
    const many = count(e.role) > 1;
    if (e.role === 'witness') e.label = `Witness ${String(n)}`;
    else if (e.role === 'other') e.label = `Person ${String(n)}`;
    else e.label = many ? `${cap(e.role)} ${String(n)}` : `the ${cap(e.role)}`;
  }
  const dup = new Map<string, number>();
  let loose = 0;
  for (const e of entities) {
    if (e.role !== 'relative') continue;
    const h = e.holder;
    const base =
      h === undefined
        ? undefined
        : typeof h === 'string'
          ? `the ${cap(h)}`
          : h.label !== ''
            ? h.label
            : undefined;
    if (base === undefined || e.relation === undefined) {
      loose += 1;
      e.label = `Relative ${String(loose)}`;
      continue;
    }
    const label = `${base}'s ${e.relation}`;
    const n = (dup.get(label) ?? 0) + 1;
    dup.set(label, n);
    e.label = n === 1 ? label : `${label} ${String(n)}`;
  }
}
