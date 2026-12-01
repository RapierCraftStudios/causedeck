forge-stamp: issue=1192 contract=e06f434f2dbc
### Approach
Rerun: verified the branch (12 prior commits) against the contract; no new code edits were needed.
### Changes
All deliverables D1–D20 already committed (bottomLine in answer task, verified bottom line in answer-sources/ask, markdown renderer, citation chips linking to source cards, empty-state actions, i18n, stories, tests).
### Acceptance Criteria Status
R1–R4, R6–R12 ✅ (see diff origin/staging...HEAD); R5 deferred post-deploy per contract.
### Verification
V1 exit 0 (7 pass), V2 exit 0 (36), V3 exit 0 (24), V4 exit 0 (34), V5 exit 0 (34). All re-run this session.
### Notes
`forgedock conformance check` still fails: R1, R3, R6, R8, R12 report "no test deliverable linked" because the frozen contract has no test_plan and those ids are not in any test deliverable's requirements. I have no amendment kind that links a test to a requirement, so this cannot be fixed from the lane. Tests covering them exist (web copilot.test.tsx, i18n catalog test).

## Stale-list follow-up
MarkdownAnswer and Weak (copilot-panel stories) are not members of enquiry-stories.test.ts (enquiries only) or page-states.spec.ts (placeholder routes); recorded in result.json not_members.
