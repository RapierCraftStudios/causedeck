// Real-format regression (#1227): anonymised, invented judgments shaped like the imported Supreme
// Court and High Court text (cue-free body names, "X vs Y" headers, "Advs." appearance lines).
import { describe, expect, it } from 'vitest';

import { redactJudgment } from './index.ts';

interface Case {
  id: string;
  pages: string[];
  persons: string[];
  keep: string[];
}

const SC_2018 = `REPORTABLE
IN THE SUPREME COURT OF INDIA
CIVIL APPELLATE JURISDICTION
CIVIL APPEAL NO. 1234 OF 2018
Ganesh Prasad Verma vs. Mohan Lal Sethi
Mr. Vikas Singh, Sr. Adv. Mr. Pawan Rao, Adv. Ms. Neha Iyer, Adv. for the Appellant
Mr. Sunil Gupta, Advs. for the Respondent
J U D G M E N T
Hon'ble Mr. Justice Rohit Deo
1. The dispute concerns a plot at Village Rampur. Rajesh Khanna sold it to Dinesh Sharma on 3.2.2015.
2. K. Venkatesh, a neighbour, said that Mohan Sethi never lived there. Thereafter Ganesh Verma sued.
3. The High Court of Karnataka dismissed the suit under Section 34 of the Specific Relief Act.`;

const HC = `IN THE HIGH COURT OF JUDICATURE AT MADRAS
Dated: 12.03.2021
Coram: The Hon'ble Mr. Justice Anand Kulkarni
Crl.A.No. 88 of 2020
Palani Samy
Versus
The State of Tamil Nadu
By Mr. Karthik Raman, Advocate for the Appellant
Mr. R. Subramanian, Government Advocate for the Respondent
The prosecution alleged that Palani Samy and Murugan Pillai quarrelled with Selvi Devi near the bus stand.
Arjun Nair gave evidence before the Sessions Court at Chennai.`;

const CASES: Case[] = [
  {
    id: 'sc-2018',
    pages: [SC_2018],
    persons: [
      'Ganesh Prasad Verma',
      'Mohan Lal Sethi',
      'Rajesh Khanna',
      'Dinesh Sharma',
      'Venkatesh',
    ],
    keep: [
      'Vikas Singh',
      'Pawan Rao',
      'Neha Iyer',
      'Sunil Gupta',
      'Rohit Deo',
      'High Court of Karnataka',
      'Village Rampur',
      'Specific Relief Act',
    ],
  },
  {
    id: 'hc-madras',
    pages: [HC],
    persons: ['Palani Samy', 'Murugan Pillai', 'Selvi Devi', 'Arjun Nair'],
    keep: [
      'Karthik Raman',
      'Subramanian',
      'Anand Kulkarni',
      'Tamil Nadu',
      'Sessions Court at Chennai',
    ],
  },
];

const run = (c: Case) =>
  redactJudgment({ pages: c.pages.map((text, i) => ({ pageNo: i + 1, text })) });

describe('real-format', () => {
  it('R3: masks title parties for a non-sensitive judgment', () => {
    const r = run(CASES[0] as Case);
    expect(r.sensitiveCategory).toBeNull();
    expect(r.titleMasked).toBe(true);
    expect(r.caseTitle).not.toMatch(/Ganesh|Verma|Mohan|Sethi/);
    expect(r.maskReason).toBeNull();
  });

  it('R4: keeps appearance-line counsel', () => {
    for (const c of CASES) {
      const text = run(c)
        .pages.map((p) => p.text)
        .join('\n');
      for (const k of c.keep.filter((x) => /Singh|Rao|Iyer|Gupta|Raman|Subramanian/.test(x))) {
        expect(text, `${c.id}: ${k}`).toContain(k);
      }
    }
  });

  it('R7: recall and over-redaction thresholds, no judgment fully unmasked', () => {
    let persons = 0;
    let leaked = 0;
    let keeps = 0;
    let lost = 0;
    for (const c of CASES) {
      const r = run(c);
      const text = [...r.pages.map((p) => p.text), r.caseTitle ?? ''].join('\n');
      for (const p of c.persons) {
        persons += 1;
        if (text.includes(p)) leaked += 1;
      }
      for (const k of c.keep) {
        keeps += 1;
        if (!text.includes(k)) lost += 1;
      }
    }
    expect(1 - leaked / persons).toBeGreaterThanOrEqual(0.98);
    expect(lost / keeps).toBeLessThanOrEqual(0.02);
  });
});
