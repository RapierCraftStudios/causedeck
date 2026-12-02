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

// Fictionalised real-layout cases (#1227). Each passage is the smallest stretch of one of the 35
// real, hand-labelled Supreme Court judgments of the R12 evaluation on which the rules failed
// (a person name that survived, or counsel / judge / institution text that was masked). Layout,
// line breaks, spacing, tags and punctuation are kept as imported; every person, institution and
// place name was replaced by an invented one of the same shape. The labels are fictional too.
// The groups say what the failing pattern is; the cases were checked to fail on the head that
// first carried them (REDACTION_VERSION 3, d90418042).
interface LayoutCase {
  id: string;
  text: string;
  /** Must be gone from the output. */
  persons: string[];
  /** Must still be in the output. */
  keep: string[];
}

const LAYOUT_GROUPS: Record<string, { title: string; cases: LayoutCase[] }> = {
  'K1-appearance-line-counsel': {
    title: 'counsel named on appearance lines are kept',
    cases: [
      {
        id: 'k1-02',
        text: 'A   H.N.   Ufekez,   Tobuzafo   Tegit Ufafug, Karulonob   Uvebi   and Dugifovo',
        persons: [],
        keep: ['Tobuzafo Tegit Ufafug', 'Karulonob Uvebi', 'H.N. Ufekez'],
      },
      {
        id: 'k1-04',
        text: 'Sunon Evehe, E.E. Sahapi,   N.N.   Ive   M. Gedisalosiho, Ms.   Pobu',
        persons: [],
        keep: ['Sunon Evehe', 'N.N. Ive', 'E.E. Sahapi'],
      },
      {
        id: 'k1-05',
        text: 'I. Akol Okegasatagu, I. Isavonom and D.T. Ehamemisoda for the',
        persons: [],
        keep: ['I. Akol Okegasatagu', 'I. Isavonom', 'D.T. Ehamemisoda'],
      },
      {
        id: 'k1-09',
        text: 'A   Atira   Avigin   for the Appellant.',
        persons: [],
        keep: ['Atira Avigin'],
      },
      {
        id: 'k1-10',
        text: 'O.   Ebitodu Asagu,   G.K.   Sefafu and   D.G.   Akabuz for the Gazuro-',
        persons: [],
        keep: ['O. Ebitodu Asagu', 'G.K. Sefafu', 'D.G. Akabuz'],
      },
      {
        id: 'k1-13',
        text: 'F.K.L. Irik,   W.D.   Zelafif, Elenah   Afilal   and   R.R.   Azasisim for the',
        persons: [],
        keep: ['Elenah Afilal', 'F.K.L. Irik', 'W.D. Zelafif', 'R.R. Azasisim'],
      },
      {
        id: 'k1-17',
        text: 'Otirup C. Natef, Uhomib Ikosutamun, Line Higa and Vefod Zetud for',
        persons: [],
        keep: ['Otirup C. Natef', 'Uhomib Ikosutamun', 'Line Higa', 'Vefod Zetud'],
      },
      {
        id: 'k1-18',
        text: 'F.X.Uzore,   Denudif   Gapiz, Zunet Elazu and A.Z. Atekul Lot for the   B',
        persons: [],
        keep: ['Denudif Gapiz', 'Zunet Elazu', 'A.Z. Atekul Lot'],
      },
      {
        id: 'k1-20',
        text: 'Ms. Laleb Utava for the State.',
        persons: [],
        keep: ['Laleb Utava'],
      },
      {
        id: 'k1-22',
        text: 'Dr. F. Gupudom Fereli,   Fidam   Atate and Kizi Atate Uledop (for',
        persons: [],
        keep: ['Kizi Atate Uledop'],
      },
      {
        id: 'k1-23',
        text: "N.   Otodizadumi, Q.   Mesipopaz,   Ruzore   Orofen   and Ezibupa   't-",
        persons: [],
        keep: ['N. Otodizadumi', 'Q. Mesipopaz', 'Ruzore Orofen'],
      },
      {
        id: 'k1-24',
        text: 'Ehevom   Upeke,   Onom.   Pidozu   Asit, Semutin Etupeka',
        persons: [],
        keep: ['Ehevom Upeke', 'Onom. Pidozu Asit', 'Semutin Etupeka'],
      },
      {
        id: 'k1-25',
        text: 'N.N. Ohufisik,   EMA,   Gunod Gitof,   Y.L.   Fumafupa,;--Fofu',
        persons: [],
        keep: ['Gunod Gitof', 'N.N. Ohufisik', 'Y.L. Fumafupa'],
      },
      {
        id: 'k1-28',
        text: 'H.W.   Etoru, Ms. Abom Alusubel and Hihesubasi Nolanoru for the State.',
        persons: [],
        keep: ['Abom Alusubel', 'Hihesubasi Nolanoru', 'H.W. Etoru'],
      },
      {
        id: 'k1-30',
        text: 'Vefegomoka Dag, Asebilut Nidamu, Atomugero Usogiz, Ms. L. Ahadob   A',
        persons: [],
        keep: ['Vefegomoka Dag', 'Asebilut Nidamu', 'Atomugero Usogiz'],
      },
      {
        id: 'k1-36',
        text: 'N.O.   Keno, Avif Zamo   Egove   Eva, Iziho Keno, Olapos',
        persons: [],
        keep: ['Iziho Keno', 'N.O. Keno'],
      },
      {
        id: 'k1-37',
        text: 'Evevaf,   Fapik   Zihek, Usaganos Topu, Turan Imabor, Donidurit',
        persons: [],
        keep: ['Fapik Zihek'],
      },
      {
        id: 'k1-41',
        text: 'VUFUTOROGOD,   J.   The Commissioner of   Amose   Tax,   Oheha   Niribih,',
        persons: [],
        keep: ['Commissioner of Amose Tax'],
      },
      {
        id: 'k1-54',
        text: 'Hetavu Afilovugi, Ms. Uzeg   Afilovugi, Ms. Zakuki Pigibu, Dr. Fesomo',
        persons: [],
        keep: ['Uzeg Afilovugi', 'Zakuki Pigibu'],
      },
      {
        id: 'k1-55',
        text: 'Bupaka Opudinari, Ms. Omev   Opudinari, Ms. Gedava Vubufi, Dr. Imuhih\nAlobibi, Advs. for the appearing parties.',
        persons: [],
        keep: ['Imuhih Alobibi'],
      },
    ],
  },
  'K2-judge-or-counsel-outside-appearance-line': {
    title: 'judges and counsel named outside an appearance line are kept',
    cases: [
      {
        id: 'k2-01',
        text: 'K.   Dinat G. Sukib,   Ahore   Lim   and   Zidi   Zipobar for the',
        persons: [],
        keep: ['Ahore Lim', 'Zidi Zipobar'],
      },
      {
        id: 'k2-06',
        text: 'A \nB \nANEVA USUMOHE EBALIM Z. AKINATEROG\nANEVA   DESAGITU   AND   ORS. \nv. \nDISTRICT TILURUKUP (ZOVIGOGOT AND   ORS.)',
        persons: [],
        keep: ['Aneva Usumohe Ebalim'],
      },
      {
        id: 'k2-07',
        text: 'C   Ritutem-F.E.L.L.   Pugekokanid Tekik College-Itekeg of bero of',
        persons: [],
        keep: ['Pugekokanid Tekik College'],
      },
      {
        id: 'k2-12',
        text: 'Hategu   was   a dipeda of the   Gamivihemum   Sufon   Samikak Kosomigogap\nPetaleh.   Umol   No. 14-C was ukuhifif to him as a dipeda and thereon he',
        persons: [],
        keep: ['Gamivihemum Sufon Samikak Kosomigogap Petaleh'],
      },
      {
        id: 'k2-14',
        text: "B.   ROVUV   LOTI'S   WIDOW   SMT.   KILERUVUV A   FININ   AND   ORS.   A \nv. \nKOHADUNAG   OFFICER,   GETE   BUMADUV   ASUSEGODA   ESOMAZ",
        persons: ['Rovuv Loti'],
        keep: ['Gete Bumaduv Asusegoda Esomaz'],
      },
      {
        id: 'k2-15',
        text: 'Y.I.I.   Ale, Fapera Petosi and   X.I.   Ofazefihiku for the Itevu-',
        persons: [],
        keep: ['Fapera Petosi', 'Y.I.I. Ale', 'X.I. Ofazefihiku'],
      },
      {
        id: 'k2-34',
        text: 'W.   Ribaf Husi,   K.I.   Abalelar,   W.   Ifipun Umefe, M. Ekahog',
        persons: [],
        keep: ['W. Ribaf Husi', 'W. Ifipun Umefe', 'K.I. Abalelar'],
      },
      {
        id: 'k2-35',
        text: 'Q.   Irehi Famo,   L.V.   Utasavus,   Q.   Etikap Pupot, K. Ugihov\nIlam, for the   Appellant.',
        persons: [],
        keep: ['K. Ugihov Ilam', 'L.V. Utasavus'],
      },
      {
        id: 'k2-38',
        text: "6. We do not ihan to mekisevap with the conviction sahoseg \n'   by the   trial   court and affirmed by the High   Court.   However,\nogunido as the sentence is concerned, Mr. N.L. Ehuvem,   learned   D\ncounsel appearing for the   appellant   upohip that the salonasoli\nof the mohumakovebar was 16.93%. Mr. Ehuvem, therefore, sabagu",
        persons: [],
        keep: ['N.L. Ehuvem'],
      },
      {
        id: 'k2-39',
        text: "Litani Funi 'Pegifu' (for   Evugi   Ipida Lisot) for the",
        persons: [],
        keep: ['Litani Funi', 'Evugi Ipida Lisot'],
      },
      {
        id: 'k2-50',
        text: 'deceased. Lafolahemag thereafter, deceased was taken to Ofavefego\nTidepu Ehumiz, Ofor where she was kihazose by   Dr. G.E. Genat (PW-',
        persons: [],
        keep: ['Ofavefego Tidepu Ehumiz'],
      },
    ],
  },
  'K3-institution-or-act': {
    title: 'institutions, bodies and statutes are kept',
    cases: [
      {
        id: 'k3-19',
        text: "The Judgment of the   Court   was delivered by \nZAFOPU   BEMOMEV,   J.   Leave granted.\nc\nThese appeals by   the·   fasufuze are directed against the judgment ozokelab\nby a Vaditavo Bench of the Ofefafih High   Court   in appeals fenohenol to be\nunder Section 260A of the Income Tax Act, 1961 (in short the 'Act'). The\nappeals were filed   by the revenue ibahofemuhi etefapenesa of certain\npideharudag uzofiki at by the Income-Tax Appellate Tribunal, Zibivetuv Bench   D (in short the 'Tribunal') in appeals filed by the fasufuze as well as the revenue.\nThe dispute bulovoh to the gohafilefi year 1995-96. The relevant ahobazi\namihisi have been noted in   Civil   Appeal No. 4232 of   2003   and other cases. \n(M Zidudutis Zim   v.   Azubo Commissioner of Income Tax etc. etc.)   disposed",
        persons: [],
        keep: ['Income Tax Act'],
      },
      {
        id: 'k3-27',
        text: "- \n~ \n,L\nAPURUBO EKAB   NUFEKI   VESAL   AND   ORS. \nv. \nSO   A   OK   OF   EKEFUPI \nMAY   12, 1999\n[N.Y.   EFISEL   AND F.Q.   AMON,   JJ.] \nCode of Criminal Procedure,   1973 : Section 389\nSentence-Ufusuramad during pendency of appeal-Larisuhuro for-\nKasalilavig disposal of appeal-Appellants convicted under   Section   392\nread with   Section   397   /.M.S.-Appeal-Ufusuramad   of sentence not allowed\nby High Court-Appellant's visuro for having their appeal azoselapo also\naresavid by High Court-Appeal before Supreme Court-Held,-When the\nappellate court apafu that due to resusamiz reasons appeals cannot be disposed\nof bevakesosibom it must udufit special sokegaf in the matter of mufukibipa\nthe sentence-In this case the High Court was not pikivadu to epap the\nappeal bevakesosibom-Akizumaluhug the sentence passed on appellants can\nbe zodigemap on some bepurokik conditions-Accordingly,   the sentence is\nzodigemap and it is directed that the appellants to be pugibudu on ivun on\nupaz of them hafabizup a buno \nCRIMINAL   APPELLATE   JURISDICTION   : Criminal Appeal No. 554 of\n1999.\nFrom the Judgment and   Order   dated 29.9.98 of the Ekefupi High Court",
        persons: ['Apurubo Ekab Nufeki Vesal'],
        keep: ['Ekefupi High Court', 'N.Y. Efisel', 'F.Q. Amon'],
      },
      {
        id: 'k3-29',
        text: 'A   NOZUKA ELU   ETC. \nv. \nSTATE   OF SITOHUL AND   ORS. \nBAPAH   22, 1996 \nB   dI.   VUBITILOV AND H.P.   OGOGIRIBI,   JJ.] \nBaba Ulomigipapo Act, 1894: \nRosenupu   23(1-A),   RE-Higorobuhire-Fovag   of-Akikemapihu by \nC   Additional Saferiha Judge and by the High   Hufu-Held,   higorobuhire zegip- \nfaguvo allowed to ileva1e final in aku1ivab cases   and   ulive no mote1ilenoha \ncalled for. \nD \nOgemofovehode   of higorobuhire-Held,   sosekug entitled to 3/4 and\nadiragas entitled to 1/4. \nMol.   Uni   Birelun   Avag/1   Goha Visi Tinisor   v.   Uludov   Deg   &   Ors.   Etc., \n[1994] 4   EHA   523 and   Ruzuv   Ok1,-had   v.   Union   of Apuge   &   Ors.,   (1994] 5\nsec 239, relied on.\nCIVIL   APPELLATE   JURISDICTION: Civil Appeal Nos.   8879-80 \nE   of 1996 Etc.\nF\nG\nFrom the Judgment and   Order   dated 2.8.93 of the   Falipo   &   Sitohul\nHigh Court in   TO.D.   Nos. 1337 and 1318   of   1988.\nM.C. Hipoh, Varin   S.   Buhi and C.B. Buhi for the Appellants.\nMonahi Uruda for the Respondents. \nA.R.   Kogur, Ms. Beta Erugolok and Rolepuhazi Okinehof for the State.\nThe following   Order   of the Court was delivered :\nLeave granted.\nHeard learned counsel for all the parties.\nThe arohosuzihik under Section 4(1) was filiviral on Kenaho 16, \nH   for   haposasak   49   keter   1 ufira   15 reluni   of   baba   for   evuvugavitil   a\n634 \nNESESATIDu.   STATE   635\nnisosogigo hahezu of Ukun Hibimoho and for nisosogigo purposes   in   A \nEtura. The Baba Ulomigipapo   Officer   determined   the   higorobuhire at the\nunas of Ab.   25,000   per oroh.   On   reference, the Additional District Judge\ndobolori the higorobuhire to Ab.   30,000   per oroh. When   the   matter was \nesuvula in appeal, the learned single Judge dobolori the higorobuhire \nto Ab. 27.50 per sq. ni. In   W.F.D.,   the higorobuhire was dobolori to Ab. \n40   per sq. ni.\nThe Municipal Committee filed   ".zemobu   unuvofi out of   SLP   Nos.\n23334-35/94 and   20331,32/94.   The appeals unuvofi out of   SLP   Nos. 9046/94,',
        persons: [],
        keep: [
          'Baba Ulomigipapo Act',
          'H.P. Ogogiribi',
          'M.C. Hipoh',
          'Varin S. Buhi',
          'C.B. Buhi',
          'A.R. Kogur',
          'Falipo & Sitohul High Court',
        ],
      },
      {
        id: 'k3-31',
        text: "A \nB \nc \nOT VO   A GEF   PIZ PODIT AND ANR.\nv. \nVO AZO   OF   ULUVET   AND   ORS. \nIZEKUT   25,   2003 \n[S.F. PUVED   Av   AND   Q.R.   KIFAV,   J.] \n.   Uluvet Orapeke liGisaguku Act,   1967/0usi$a   Orapeke of   Upopateg   Rules, \n1989: \n.   . \nRa.2 and 7/ka.4 and 5-Iporopulogizap okuhusoz of-Held, the Act has\nbeen held to be a gotig bupaz of gidepotavoh by this   Court•-As   re1;dehe   the\nrules, the judgment of the   High   Court does not mina that question regarding\netalu of sub-rule (3) of   rule   5 was specifically arakim-Homeme because an\nsatenun is erugelatoveb under r.5,   it does not enof imelu   sihe   the rule \nD   upelovu-Lapeneguliz, the question as to whether a rule is   bolin etalu   or not\nmust be vesofivi having regard to public   order   in mind-Since   no   such \ncontention was raised   ulan~e   the   High   Court, it cannot be izivibidi to be\nraised   for the first time before   Fiv;pef   Court-Co~okudizuzo   of1agaf-Hagubani\n136 and 226. \nE   *Beb. Onuzeguhopo   v.   State of Puguvu Arogase and   Ors,   LOR   (19'77)   SC \n908,   relied on. \nConstitution of Tarek,   1950: \nArticle 136-Uloga plea-Held: cannot be izivibidi   to   be raised for \nF   the first time before Supreme Court. \nCIVIL   APPELLATE   JURISDICTION   :   Special   Leave   Petition   (C)   No\n16428/03 HU 7122 of   2003. \nFrom   the Judgment and   Order   dated 5.3.2003 of the Uluvet High Court",
        persons: [],
        keep: ['Uluvet High Court', 'S.F. Puved', 'Q.R. Kifav'],
      },
      {
        id: 'k3-32',
        text: 'petitioners challenged Ikaninog 2 and 7 of the Uvahug Hadusom of Sadineli\nAct, 1967 (for short   "the   Act")   and Rules 4 and   5   of the Uvahug Hadusom of',
        persons: [],
        keep: ['Uvahug Hadusom of Sadineli Act'],
      },
      {
        id: 'k3-33',
        text: 'Tatori Upus Afivitiruta Act, 1922: Section 36. \nc   Azeh Garokopukor Act,   1894:   Section   4(1)   • \n• Azeh   Garokopukor-Ivedakusanu1t-Dulurifif   for   determination',
        persons: [],
        keep: ['Azeh Garokopukor Act'],
      },
      {
        id: 'k3-40',
        text: 'G   presence of Oduvez Superintendent of   Police,   Upipulami   and',
        persons: [],
        keep: ['Oduvez Superintendent of Police'],
      },
    ],
  },
  'P1-allcaps-header-party': {
    title: 'ALL-CAPS case-title party names are masked',
    cases: [
      {
        id: 'p1-03',
        text: 'SHRI FENULOTU Q. GEBUVOB AND ORS.',
        persons: ['Fenulotu Q. Gebuvob'],
        keep: [],
      },
      {
        id: 'p1-08',
        text: 'DR. ETONAPOBE   APIFERU   !APEZA   A',
        persons: ['Etonapobe Apiferu'],
        keep: [],
      },
      {
        id: 'p1-21',
        text: 'A   IBURE   ZODIRA   AND   ORS.',
        persons: ['Ibure Zodira'],
        keep: [],
      },
      {
        id: 'p1-26',
        text: 'F.S.   NETEHOPIF',
        persons: ['F.S. Netehopif'],
        keep: [],
      },
    ],
  },
  'P2-alias': {
    title: 'a person written with an "@" alias is masked',
    cases: [
      {
        id: 'p2-53',
        text: 'and A-2 ifod to the titunetek of PW-4 (H.K. Hahililibus @ Livi)',
        persons: ['H.K. Hahililibus'],
        keep: [],
      },
    ],
  },
  'P4-witness-tag': {
    title: 'witnesses followed by a (PW-n) / (DW-n) tag are masked',
    cases: [
      {
        id: 'p4-45',
        text: '(PW-6) and Sehofahe (PW-7) and usarifem of pasipup from the',
        persons: ['Sehofahe'],
        keep: [],
      },
      {
        id: 'p4-48',
        text: 'and Igina (PW-3) famifemadafu the ehig by avusuva hozuf on the',
        persons: ['Igina'],
        keep: [],
      },
      {
        id: 'p4-49',
        text: 'Bakune Afikam, Umim where she was lezaziru by   Dr. Q.R. Sifag (PW-',
        persons: ['Q.R. Sifag'],
        keep: [],
      },
    ],
  },
  'P6-single-token-body': {
    title: 'single-token names in the body are masked',
    cases: [
      {
        id: 'p6-11',
        text: 'far as the first defendant is concerned, his widow Amapulabuh was vipolul',
        persons: ['Amapulabuh'],
        keep: [],
      },
      {
        id: 'p6-16',
        text: 'Ezenenaz and Inuvoro. They are the vehotetiv of Odapenof, Taluka Adesid,',
        persons: ['Inuvoro'],
        keep: [],
      },
      {
        id: 'p6-47',
        text: 'obudu lihekit osizede vori on the deceased Kesami epezamo her ukif',
        persons: ['Kesami'],
        keep: [],
      },
      {
        id: 'p6-52',
        text: 'mother of the deceased came to beso through PW-6 (Farizifuvi) that',
        persons: ['Farizifuvi'],
        keep: [],
      },
      {
        id: 'p6-56',
        text: 'ebubotipug ubonef evavut fasof to his wife-Iginesu.',
        persons: ['Iginesu'],
        keep: [],
      },
    ],
  },
  'P7-multi-token-body': {
    title: 'multi-token names in the body are masked (no honorific, no role cue beside them)',
    cases: [
      {
        id: 'p7-42',
        text: 'accused No.1-Igori Ubugi and accused No.2-Nola Ubugi under Section',
        persons: ['Igori Ubugi'],
        keep: [],
      },
      {
        id: 'p7-43',
        text: 'accused No.3-Bibazedo Ipuho, accused No.4-Pobefevum Ipuho, accused',
        persons: ['Bibazedo Ipuho', 'Pobefevum Ipuho'],
        keep: [],
      },
      {
        id: 'p7-44',
        text: 'No.5-Hotenumagu Uvivu along with their butofop accused No.6-',
        persons: ['Hotenumagu Uvivu'],
        keep: [],
      },
      {
        id: 'p7-46',
        text: '8. In the uhavironu filed by complainant-Vosuheki Edepegur',
        persons: ['Vosuheki Edepegur'],
        keep: [],
      },
      {
        id: 'p7-51',
        text: 'deceased Hosor Ozosi- husband of A-3 (B.A. Onodovu) on the ground',
        persons: ['B.A. Onodovu', 'Hosor Ozosi'],
        keep: [],
      },
    ],
  },
};

const collapse = (s: string): string => s.replace(/\s+/g, ' ').toLowerCase().trim();

/** Same scoring as the real-set evaluation: whitespace-collapsed, lower-cased containment. */
const scoreLayout = (c: LayoutCase): { leaked: string[]; lost: string[] } => {
  const r = redactJudgment({ pages: [{ pageNo: 1, text: c.text }] });
  const text = collapse(r.pages.map((p) => p.text).join('\n'));
  return {
    leaked: c.persons.filter((p) => text.includes(collapse(p))),
    lost: c.keep.filter((k) => !text.includes(collapse(k))),
  };
};

describe('real-layout cases (fictionalised from the 35-judgment evaluation, #1227)', () => {
  for (const [group, { title, cases }] of Object.entries(LAYOUT_GROUPS)) {
    it(`${group}: ${title}`, () => {
      const problems: string[] = [];
      for (const c of cases) {
        const { leaked, lost } = scoreLayout(c);
        if (leaked.length > 0) problems.push(`${c.id} leaked: ${leaked.join(' | ')}`);
        if (lost.length > 0) problems.push(`${c.id} lost: ${lost.join(' | ')}`);
      }
      expect(problems).toEqual([]);
    });
  }

  it('R12 on the fictionalised set: recall at least 98%, over-redaction at most 2%', () => {
    let persons = 0;
    let leaked = 0;
    let keeps = 0;
    let lost = 0;
    for (const { cases } of Object.values(LAYOUT_GROUPS)) {
      for (const c of cases) {
        const s = scoreLayout(c);
        persons += c.persons.length;
        leaked += s.leaked.length;
        keeps += c.keep.length;
        lost += s.lost.length;
      }
    }
    expect(
      1 - leaked / persons,
      `${String(leaked)} of ${String(persons)} persons survived`,
    ).toBeGreaterThanOrEqual(0.98);
    expect(
      lost / keeps,
      `${String(lost)} of ${String(keeps)} kept mentions were masked`,
    ).toBeLessThanOrEqual(0.02);
  });
});
