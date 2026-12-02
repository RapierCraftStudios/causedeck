forge-stamp: issue=492 contract=6e125d5f7827
### Approach
Recovery pass: CI prettier failure on templates.json fixed; audit and gitleaks failures are pre-existing (cross-spawn/ws advisories, old history in compose-smoke.sh) and outside the deliverables.
### Changes
- packages/fetch/fixtures/ecourts-captchas/templates.json: prettier-formatted.
### Acceptance Criteria Status
R1-R9 ✅ (see result.json); R2/R3/R6 conformance link blocked.
### Verification
captcha:accuracy: 97.4% (564/579) exit 0 (earlier exit 1 was the sparse-checkout-missing templates.json). V3, V4, G1 pass.
### Notes
No behavior change.

### CI fix (test-shard rest)
`@causedeck/fetch#test` failed with "Unhandled Error: [vitest-worker] Timeout calling onTaskUpdate" although all 105 tests passed: the held-out accuracy test ran ~92 s of synchronous CPU under coverage on the CI runner and starved vitest's worker RPC. Fix: captcha-ecourts-accuracy.test.ts yields to the event loop (setImmediate) before each solve. No production code changed; accuracy gate unchanged (locally 5 s, passes).

### CI recheck (test-shard rest)
The failing check is the vitest-worker onTaskUpdate timeout in captcha-ecourts-accuracy.test.ts (CPU-bound held-out loop starving worker RPC under coverage). Already fixed at 5212479b by yielding (setImmediate) before each solve; re-ran locally: 6/6 pass in ~5 s. No further code change.
