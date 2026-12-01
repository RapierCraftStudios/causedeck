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

// Anonymised copies of the layouts that survived or over-redacted on the real labelled set (#1227).
const SC_2019 = `IN THE SUPREME COURT OF INDIA
CRIMINAL APPELLATE JURISDICTION
CRIMINAL APPEAL NO. 410 OF 2019
Shri Lakshman Das Bhatia ... Appellant
VERSUS
State of Haryana & Anr. ... Respondents
Appearances:
Mr. Rahul Mehta and Mr. Amit Shah, Advs. for the Appellant
Ms. Pooja Nair, Mr. Tarun Bose, Advs.
Dr. Anil Menon, Sr. Adv. Ms. Rita Das, AOR for the Respondent(s)
Mr. Kiran Joshi, Sr. Adv.
Ms. Seema Pillai, Adv.
for the Respondent No. 2
Bench: Abhay Kulshreshtha, J. Sanjay Tandon, J.
J U D G M E N T
Abhay Kulshreshtha, J.
1. The appellant Lakshman was tried with his brother Hemant Bhatia accused of the offence.
2. Hemant Bhatia accused had been seen with Girish Anand accused near the market.
3. Kamla widow of the deceased gave a statement; Kamla deceased no longer lived there.
4. The complaint was filed through Revathi at the police station of the National Highways Authority.
5. As deposed by Dr. Prakash Naidu, the doctor, the injuries were old. Nirmala told the court so.
………………………………J.
(Sanjay Tandon)`;

const SC_DR_HEADER = `IN THE SUPREME COURT OF INDIA
CIVIL APPEAL NO. 77 OF 2020
Shri Venkata Subba Rao ... Petitioner
Dr. Meena Kapoor ... Respondent
Union of India and State Bank of India were impleaded.
Before the Securities Appellate Tribunal the matter was heard by Hon'ble Mr. Justice Rohit Deo.
Venkata Subba Rao sold the land to Meena Kapoor in 2016.`;

CASES.push(
  {
    id: 'sc-2019-appearance',
    pages: [SC_2019],
    persons: [
      'Lakshman Das Bhatia',
      'Lakshman',
      'Hemant Bhatia',
      'Girish Anand',
      'Kamla',
      'Revathi',
      'Prakash Naidu',
      'Nirmala',
    ],
    keep: [
      'Rahul Mehta',
      'Amit Shah',
      'Pooja Nair',
      'Tarun Bose',
      'Anil Menon',
      'Rita Das',
      'Kiran Joshi',
      'Seema Pillai',
      'Abhay Kulshreshtha',
      'Sanjay Tandon',
      'State of Haryana',
      'National Highways Authority',
    ],
  },
  {
    id: 'sc-shri-dr-header',
    pages: [SC_DR_HEADER],
    persons: ['Venkata Subba Rao', 'Meena Kapoor'],
    keep: ['Union of India', 'State Bank of India', 'Securities Appellate Tribunal', 'Rohit Deo'],
  },
);

const SC_LONG = `IN THE SUPREME COURT OF INDIA
CIVIL APPEAL NO. 9 OF 2019
Gopal Krishna Reddy ... Appellant
Rukmini Bai Shetty ... Respondent
Mr. Anand Rajan, Sr. Adv., Mr. Bhaskar Dutta, Ms. Charu Lata, Mr. Dinesh Kumar Tiwari, Mr. Eshan Sinha, Ms. Fatima Begum, Mr. Girish Menon, Mr. Harish Rao, Mr. Imran Qureshi, Advs. for the Appellant
Mr. Jayant Bhat and Ms. Kavita Rawat, Advs. Mr. Lalit Modi, AOR
Gopal Krishna Reddy, Rukmini Bai Shetty and the Bank were parties. Rukmini Bai Shetty deposed.`;

CASES.push({
  id: 'sc-long-appearance',
  pages: [SC_LONG],
  persons: ['Gopal Krishna Reddy', 'Rukmini Bai Shetty'],
  keep: [
    'Anand Rajan',
    'Dinesh Kumar Tiwari',
    'Imran Qureshi',
    'Jayant Bhat',
    'Kavita Rawat',
    'Lalit Modi',
  ],
});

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
      for (const k of c.keep.filter((x) =>
        /Singh|Pawan Rao|Iyer|Gupta|Raman|Subramanian|Mehta|Shah|Rajan|Tiwari|Qureshi|Bhat|Rawat|Modi|Nair|Bose|Menon|Das|Joshi|Pillai/.test(
          x,
        ),
      )) {
        expect(text, `${c.id}: ${k}`).toContain(k);
      }
    }
  });

  it('R7: recall and over-redaction thresholds, no judgment fully unmasked', () => {
    let persons = 0;
    let leaked = 0;
    let keeps = 0;
    let lost = 0;
    const leaks: string[] = [];
    const losses: string[] = [];
    for (const c of CASES) {
      const r = run(c);
      const text = [...r.pages.map((p) => p.text), r.caseTitle ?? ''].join('\n');
      for (const p of c.persons) {
        persons += 1;
        if (text.includes(p)) {
          leaked += 1;
          leaks.push(`${c.id}: ${p}`);
        }
      }
      for (const k of c.keep) {
        keeps += 1;
        if (!text.includes(k)) {
          lost += 1;
          losses.push(`${c.id}: ${k}`);
        }
      }
    }
    expect(1 - leaked / persons, `leaked: ${leaks.join(' | ')}`).toBeGreaterThanOrEqual(0.98);
    expect(lost / keeps, `lost: ${losses.join(' | ')}`).toBeLessThanOrEqual(0.02);
  });
});
