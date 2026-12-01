forge-stamp: issue=1002 contract=f976aa288e84
### Approach
All 20 checkov skips and 3 tflint-ignores reviewed and kept; each skip cites a T-INFRA id from a new register; a guard test enforces it.
### Changes
- docs/engineering/infra-accepted-risks.md: register T-INFRA-01..08, inventory, tflint-ignore reasons
- infra/terraform/modules/{aws-rds-postgres,aws-s3-documents,aws-alb-multinode,vps-do-blr1}/main.tf: comments only
- infra/terraform/test/accepted-risks.test.mjs: guard test (skips cite ids, ids in register, tflint-ignores documented)
### Acceptance Criteria Status
- R1 ✅ docs/engineering/infra-accepted-risks.md:7
- R2 n/a (not-applicable, set 2026-11-02)
- R3 ✅ infra/terraform/modules/aws-rds-postgres/main.tf:19
- R4 ✅ docs/engineering/infra-accepted-risks.md:9
- R5 ✅ docs/engineering/infra-accepted-risks.md:23
### Verification
- V1 node --test infra/terraform/test/accepted-risks.test.mjs: pass (3/3); fails on base (no ids in skips).
### Notes
Comment-only changes; no behaviour change.

### Sibling-list review
The 10 flagged tests do not enumerate docs/engineering files; infra-accepted-risks recorded as not_members in result.json.

### Sibling-list check
The 10 flagged tests do not reference docs/engineering; recorded as not_members in result.json. No test edits.

- Conformance limitation: `conformance check` reports R1/R5 as "no test deliverable linked" because frozen contract D6 links only R3/R4. The guard test (infra/terraform/test/accepted-risks.test.mjs) also covers the tflint-ignore register (R5) and per-skip review (R1); V1 runs it green. Contract not editable by this lane; amendment add-deliverable already recorded.

- Sibling-list check: all 10 flagged tests were inspected; none enumerates docs files, so `infra-accepted-risks` is recorded in result.json `not_members` with a per-test reason.
