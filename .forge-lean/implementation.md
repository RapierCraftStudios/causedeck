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
None of the 10 flagged tests enumerate docs/engineering files; recorded as not_members in result.json.

## CI failure: audit (security.yml "Audit gate (production, high and above with a fix)")
Unrelated to this diff; no code changed. The step runs `pnpm audit:prod`, which checks production dependencies
for high+ advisories that have a fix. This branch changes only docs, Terraform comments and a node test under
infra/terraform/test; it touches no package.json or pnpm-lock.yaml. The failure comes from a newly published
advisory against a dependency already on the base branch, so it needs a dependency bump on its own lane.

### CI follow-up: audit job
The failing check is the `audit` job, step "Audit gate (production, high and above with a fix)". It audits production dependencies in the lockfile. This diff changes only Terraform comments, a docs register and an infra test; it touches no package.json or lockfile (verified with git diff --name-only). The failure comes from a newly published advisory on existing dependencies and is unrelated to this change, so no code was changed for it. It needs a separate dependency-bump lane.

### CI follow-up: e2e (1/2)
The failing check is `e2e (1/2)`, step "Playwright (shard 1/2)". It is unrelated to this diff, which changes only a docs register, Terraform comments (`infra/terraform/modules/*/main.tf`) and a node test under `infra/terraform/test`. No `apps/web` or other app code, and no Playwright spec or config, is touched, so a flaky or timing-dependent browser test is the likely cause. No code was changed for it. V1 still passes (3 pass, 0 fail). I did not run Playwright locally, per the repo rules.

### CI follow-up: e2e (1/2)
The failing check is `e2e (1/2)`, step "Playwright (shard 1/2)". Playwright exercises the web app. This diff changes only Terraform comments, a docs register and an infra node test (git diff --name-only: no apps/ or packages/ files), so it cannot affect browser flows. Likely flaky or an existing base failure; no code was changed for it. It should be re-run or triaged separately.

### CI follow-up: e2e (1/2), second failure
`e2e (1/2)` failed again at step "Playwright (shard 1/2)" on a new run. Same assessment: the diff touches no apps/ or packages/ files, only Terraform comments, a docs register and an infra node test, so it cannot change browser flows. The repeat failure points to a flaky test or an existing failure on the base rather than this change. No code was changed; it needs triage on the base branch.

### CI follow-up: e2e (1/2), third failure
`e2e (1/2)`, step "Playwright (shard 1/2)", failed again. The diff has no apps/ or packages/ files (only Terraform comments, the register doc and an infra node test), so it cannot affect browser flows; this is a flaky or base failure unrelated to the change. No code changed. V1 passes (3/3).

### CI follow-up: e2e (1/2), third failure
`e2e (1/2)` failed a third time at "Playwright (shard 1/2)". The diff still touches no apps/ or packages/ files (only Terraform comments, a docs register and an infra node test), so it cannot affect Playwright flows. No code was changed; the shard needs triage on the base branch.
