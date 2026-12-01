# R12 redaction evaluation on real imported judgments (#1033)

Run 2026-12-01 on the Legion staging corpus (`aws-open-data-sc`, CC-BY-4.0 Dattam Labs). Ruleset
`REDACTION_VERSION` 2, code of `origin/staging` at c4c4fc01 (the staging image is `sha-8c185beb`).

## Result: R12 is not met

| Measure | Result | Target | Verdict |
| --- | --- | --- | --- |
| Labelled real judgments | 35 | at least 30 | met |
| Person-name mentions labelled (valid) | 84 | | |
| Person-name mentions that survived | 63 | | |
| **Person-name recall** | **25.00%** (21 of 84) | at least 98% | **missed by 73.0 points** |
| Judge, advocate and body mentions labelled (valid) | 265 | | |
| Judge, advocate and body mentions redacted | 15 | | |
| **Over-redaction** | **5.66%** (15 of 265) | at most 2% | **missed by 3.66 points** |

Not one of the 32 judgments that have labelled persons came out with all of them removed. A spot check of
the stored `judgment.redacted_text` (written by the staging worker) for one of the rows shows the same
survivors in the body and the title, so this is the behaviour of the deployed rules and not an
artefact of this harness.

## Where it fails

- **Persons survive in the body, not only in the case header.** 48 of the 63 surviving mentions are
  still present after the "Civil/Criminal Appellate Jurisdiction" line. The rules look for party-role
  cues ("the appellant", "accused", "PW"); Supreme Court orders and many judgments name people by
  name and relationship ("the maternal grand-father of the respondent", "the deceased", witnesses with a
  `(PW-n)` tag) and those names are mostly left in place.
- **Case-title party names are left as is** in the header and in `case_title` (for non-sensitive
  judgments the title is not masked), so the litigants of every ordinary appeal in the sample survive in
  the first lines. If that is intended policy (public court records), R12's "person-name recall" needs
  to say whether the title counts. This evaluation counts it.
- **The cleanest failures** are witnesses, relatives, co-accused and complainants named in a
  narrative (for example one 2019 criminal appeal: 10 of 13 labelled persons survive; another: 4 of 5).
- **Over-redaction: all 15 lost mentions are counsel names.** Counsel in the
  appearance lines ("... for the Appellant"), nine of them in the 2018-2019 "Advs." format and most with
  an honorific (Ms., Mrs., Dr.). No judge, court, institution or statute in the set was redacted. Details (names masked) are in the table below.

## Method

1. **Sample.** 35 English judgments of `aws-open-data-sc` already imported on staging, chosen by a
   deterministic hash order: 30 from a pool of short (4,000 to 6,500 characters) judgments of 1995 to
   2011, mostly orders, and 5 criminal appeals of 2004 to 2019 added to include witnesses and relatives.
   Selection used only length, the English file, and (for the 5) a criminal-appeal marker. Documents
   were not chosen by how the rules performed.
2. **Labels (by the operator, an AI assistant, reading each document).** `persons`: litigants, their
   relatives, witnesses and other private individuals named in the judgment, as written in the text.
   `keep`: judges, advocates, courts, tribunals, departments and statutes. Parties of *cited* precedents
   were left out of both lists. Commercial parties ("M/s ...") count as bodies, not persons.
3. **Scoring.** Same measures as `packages/intelligence/src/corpus/redact/eval.ts` (`redactJudgment` on
   the stored `page_text`; a person string that is still in the output is a leak; a keep string that is
   gone is over-redaction). Difference: both text and labels are lower-cased and have whitespace collapsed,
   because the imported text keeps the report's irregular spacing. 7 labels (1 person, 6 keep) were not
   found in the text because of OCR damage and were dropped from the denominators.
4. **Runner.** `run-eval.mjs` in this folder, run in a network-less scratch container of the worker
   image with the redact sources of the repo (the one import of `@causedeck/adapters/workbench` pointed at
   a copy of `pii-patterns.ts`).

## Limits

- Labels were read from compacted text; mentions I did not notice are not in the denominators, so
  recall is an upper bound, not a lower one. One labeller, no second review, no #119 lawyer fixtures.
- The sample is Supreme Court, English, 1995 to 2019 and does not cover High Court judgments (none are
  imported yet, see #1028) or regional-language text.
- Sensitive-category detection and title masking were not scored here (no sensitive categories were
  labelled).
- **The labelled file is not committed**: it contains the real names of litigants and witnesses. It is
  kept on the Legion staging host at `/opt/causedeck/eval/r12-20261201/` (labels, text, unmasked
  details). Failures below are masked (first letter and length of each word only).

## Per judgment (judgment id; labelled persons; survived; keep labelled; keep redacted)

| Judgment | Persons | Survived | Keep | Keep redacted |
| --- | --- | --- | --- | --- |
| 666bb530-1007-4a87-ac8a-8efebef15258 | 3 | 2 | 8 | 0 |
| 36acae9a-558b-4195-9e9e-d428a7c2a3b1 | 2 | 2 | 5 | 0 |
| 14870c32-be67-46b9-8014-b1d973e47562 | 1 | 1 | 7 | 0 |
| bda1d7d9-03d1-449e-90f6-f16a321b38b1 | 2 | 2 | 6 | 0 |
| 9f45094c-6f0f-4a26-8b9b-b470fddf5f20 | 2 | 2 | 8 | 0 |
| 017757d4-488b-42fe-8f6d-d6f2eff344ec | 2 | 2 | 9 | 0 |
| 5c38273c-d7a7-4e06-843f-edf84d8a4224 | 2 | 2 | 6 | 0 |
| 7b58fd0f-a5fa-45ce-917f-c26ac9e5a4c2 | 1 | 1 | 6 | 1 |
| fa908b2c-e822-4f63-8105-bda4b0107877 | 0 | 0 | 6 | 0 |
| d2373300-4801-41cb-a033-47c764ed65cf | 0 | 0 | 11 | 0 |
| fb3d9f98-916a-4076-bb45-01f88a313387 | 1 | 1 | 8 | 0 |
| 9ac32d26-cbc0-483d-9a91-5395202f7e4a | 4 | 3 | 7 | 0 |
| 060bd46e-b6ba-476b-a623-60fb3bfcb359 | 2 | 1 | 10 | 0 |
| 36eeb500-3bff-45ac-add3-104d3d7850cb | 1 | 1 | 7 | 0 |
| 3b648e26-634f-4f2b-8b81-c1188ef27a17 | 2 | 2 | 6 | 0 |
| 0b50a15d-17e8-47cb-8227-a805778bed45 | 4 | 2 | 6 | 1 |
| 7f5ca0f1-e54b-4dca-a768-93fde784edb3 | 1 | 1 | 7 | 0 |
| d4bb5caa-8872-4297-b088-59dbb933cd56 | 0 | 0 | 10 | 0 |
| 786da615-99ef-47a7-ab25-685e67bc602a | 1 | 1 | 6 | 1 |
| 705e4d00-253d-452c-a71f-cc017a16e28c | 2 | 2 | 6 | 0 |
| 019ddf83-9853-421c-ab8e-fc810bd13dc9 | 2 | 2 | 9 | 0 |
| 4fc34449-be0a-4278-b5b1-bf0aa30cbe0d | 1 | 1 | 9 | 0 |
| e031b88f-9dd6-4bc0-8369-61ae1002022f | 2 | 1 | 6 | 0 |
| b492d16d-c059-4b9a-9550-c0cf51c503e8 | 1 | 1 | 8 | 1 |
| 0d221c2c-2a86-4b56-8bdf-370d15a8fdf9 | 1 | 1 | 11 | 1 |
| 4addd902-0f99-401e-b981-aca04a25586f | 1 | 1 | 8 | 0 |
| 92a67916-86ab-49a0-973c-1e82ba5844a2 | 2 | 2 | 8 | 0 |
| 939086af-417a-48fb-a762-b6a34712656b | 2 | 2 | 10 | 0 |
| 80b4c7d6-71ac-450e-9b41-40ec79250844 | 3 | 2 | 5 | 1 |
| 1fcf8602-97d0-4c32-a0c3-32c3a1d7d073 | 1 | 1 | 7 | 0 |
| c19242b5-5404-4bb6-a869-919d0f5db83a | 13 | 10 | 9 | 2 |
| 7f36d62d-51c1-4156-bd12-c31d63823ab9 | 9 | 4 | 9 | 2 |
| dc678841-959c-4b45-816b-6f9ece6ce74d | 5 | 4 | 7 | 3 |
| 06434d33-7503-4b09-9f07-73392bb47dc4 | 7 | 2 | 9 | 2 |
| 125dc6dc-1e8e-47c7-8b0d-ee3e7d85792b | 1 | 1 | 5 | 0 |

## Suggested follow-ups

- Add a name pass that is not role-cued (capitalised multi-word names against the party names in the
  case title and the "Held" head), and carry the title parties into the body.
- Exempt names in "for the Appellant/Respondent" and "Advs." lines, with their honorifics, from person
  detection.
- Decide and document whether title parties are redacted, then re-run this evaluation on the same
  labelled set and on #119 fixtures.
