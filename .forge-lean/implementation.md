forge-stamp: issue=1002 contract=0bbf6d01e9c8
### Approach
Reviewed all 20 checkov skips and 3 tflint-ignores; all kept, each cites a T-INFRA id from a new register. A node guard test enforces it.
### Changes
- docs/engineering/infra-accepted-risks.md: register T-INFRA-01..08, skip inventory, tflint-ignore reasons
- infra/terraform/modules/{aws-rds-postgres,aws-s3-documents,aws-alb-multinode,vps-do-blr1}/main.tf: skip reasons cite T-INFRA ids (comments only)
- infra/terraform/test/accepted-risks.test.mjs: guard test
### Acceptance Criteria Status
- R1 ✅ docs/engineering/infra-accepted-risks.md:7 (no skip rejected, so no fix issue)
- R2 n/a (contract: not-applicable)
- R3 ✅ docs/engineering/infra-accepted-risks.md:9-18
- R4 ✅ docs/engineering/infra-accepted-risks.md:30
### Verification
- V1 grep check: exit 0. V2 register id check: exit 0.
- node --test infra/terraform/test/accepted-risks.test.mjs: pass (fails on base: skips lack T-INFRA ids).
### Notes
Comment-only changes; no behaviour change.

## Sibling-list check
The 10 flagged tests do not enumerate docs/engineering files; recorded as not_members in result.json. No test edits.

Rerun note: V1, V2 and `node --test infra/terraform/test/accepted-risks.test.mjs` re-run green. `conformance check` still reports R1/R3/R4 "no test deliverable linked": it reads only the frozen contract, which has no test deliverable or test validate row. The guard test is declared through the add-deliverable amendment in result.json, which the local check does not read.
