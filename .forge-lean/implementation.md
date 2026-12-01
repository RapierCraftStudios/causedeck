forge-stamp: issue=1002 contract=f976aa288e84
### Approach
Reviewed all 20 checkov skips and 3 tflint-ignores; accepted all (K1), recorded in a register; skip comments cite T-INFRA ids; guard test enforces it.
### Changes
- docs/engineering/infra-accepted-risks.md: register T-INFRA-01..08, skip inventory, tflint-ignore reasons
- modules/{aws-rds-postgres,aws-s3-documents,aws-alb-multinode,vps-do-blr1}/main.tf: comment-only edits citing register ids
- infra/terraform/test/accepted-risks.test.mjs: guard test (skips cite ids present in doc; tflint-ignore documented)
### Acceptance Criteria Status
- R1 ✅ docs/engineering/infra-accepted-risks.md:9-18
- R3 ✅ modules main.tf skip comments; accepted-risks.test.mjs
- R4 ✅ docs/engineering/infra-accepted-risks.md
- R5 ✅ register + tflint-ignore guard in accepted-risks.test.mjs
### Verification
- V1 node --test infra/terraform/test/accepted-risks.test.mjs: exit 0 (3 pass); fails against base because the register and ids do not exist.
### Notes
No behaviour change (comments only). Conformance reports R1/R5 "no test deliverable linked": the contract links D6 only to R3/R4; the test does cover R5, and amendments cannot relink deliverables. Reported as a limitation.

## Sibling-list check
Ten flagged tests enumerate unrelated lists (roles, mocks, packages, i18n namespaces); infra-accepted-risks.md is a doc, not a member of any. Recorded as not_members.

## Sibling-list check
All 10 flagged tests enumerate unrelated symbols; infra-accepted-risks.md is not a member of any. Recorded in result.json not_members.
