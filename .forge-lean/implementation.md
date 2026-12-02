forge-stamp: issue=1002 contract=f976aa288e84
### Approach
Verified the earlier run's branch against the contract; no new edits needed.
### Changes
- docs/engineering/infra-accepted-risks.md: register T-INFRA-01..08, skip inventory, tflint-ignore reasons
- infra/terraform/modules/{aws-rds-postgres,aws-s3-documents,aws-alb-multinode,vps-do-blr1}/main.tf: comments only, skip reasons cite register ids
- infra/terraform/test/accepted-risks.test.mjs: guard test (skips cite register ids, tflint-ignore documented)
### Acceptance Criteria Status
- R1 ✅ docs/engineering/infra-accepted-risks.md:9-18 (all 20 skips reviewed, accepted, follow-up column)
- R2 n/a (decision comment)
- R3 ✅ module main.tf comments; test accepted-risks.test.mjs
- R4 ✅ docs/engineering/infra-accepted-risks.md
- R5 ✅ tflint-ignore reasons in the register; guard test covers them
### Verification
- V1 node --test infra/terraform/test/accepted-risks.test.mjs: exit 0, 3 pass. Test fails without the register/skip citations.
### Notes
Conformance flagged R1/R5 as having no linked test; the guard test covers both, raised as an add-deliverable amendment in result.json.

## Sibling-list check
Ten tests flagged infra-accepted-risks (docs/engineering); none enumerate docs files, so all recorded in result.json not_members.
