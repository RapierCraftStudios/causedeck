forge-stamp: issue=1107 contract=f83e70e43d5c
### Approach
Both WhatsApp specs now clear the seeded real-clock link and challenge rows in both workspaces. The per-number limit test uses a dedicated number.
### Changes
- packages/core/src/whatsapp-link/__tests__/whatsapp-otp-send.test.ts: setup() clears whatsappLink and whatsappOtpChallenge in A and B and asserts both are empty. The limit test uses LIMIT_NUMBER and asserts B has no challenge and no `whatsapp-otp:number:` counter before the loop.
- packages/core/src/whatsapp-link/__tests__/whatsapp-link.test.ts: the same clearing and guard in setup(); the comment is updated.
- packages/core/src/attention/__tests__/attention.test.ts and packages/core/src/status-links/__tests__/resolve.test.ts: test-only date-independence fixes from the earlier commit (#1111).
### Acceptance Criteria Status
- R1 ✅ whatsapp-otp-send.test.ts:44-58, whatsapp-link.test.ts:27-39
- R2 ✅ whatsapp-otp-send.test.ts:20, :116-134
### Regression tests (strengthened)
- whatsapp-otp-send.test.ts: 'a pending challenge stamped after the injected clock trips the cooldown until it is cleared' re-creates the seeder's later-stamped challenge, expects RATE_LIMITED, then clears it with the shared helper and expects the send to succeed (R1).
- whatsapp-otp-send.test.ts: 'a per-number counter written on the real clock blocks only that number, not LIMIT_NUMBER' exhausts NUMBER's key on the real clock, expects RATE_LIMITED under the injected clock, and expects LIMIT_NUMBER to send (R2).
### Verification
- V1 pass, V2 pass, V3 pass, G1 pass. The conformance check passes. Prettier --check is clean.
- The guard assertions fail if the seeded rows survive. Mutation check: with the challenge delete removed from the clearing helper, all 9 cases in whatsapp-otp-send.test.ts fail, including both new ones.
### Notes
Test-only change. No behaviour change and no env vars.
Known flake (not from this change): `app_audit_append` intermittently fails with `audit_event_chain_uq` (duplicate prev_hash) in these specs on this host. The unmodified origin/staging spec showed it too (1 failure in 8 runs). It is a chain-tail ordering problem in the db layer (`created_at DESC, id DESC`), which this contract does not cover. Conformance passed on one run and hit the flake on another; the spec files passed on reruns.

### Post-merge check
The reported failure (`turbo: command not found`, exit 127) is a host tooling gap, not a code or merge defect: the merge with staging had no duplicate keys or symbols. Re-ran G1 (4 files, 32 tests) twice after the merge: pass. One earlier run hit the known audit_event_chain_uq flake above (a different test each time; both specs pass alone).

### Merge re-check (2026-12-01)
`turbo` is not on PATH here, so the scoped typecheck was run directly: `tsc --noEmit` in packages/core exits 0 on the merged tree. G1 passes again (4 files, 32 tests) and eslint on the two specs is clean. No code change was needed.

### Re-check 2
`turbo` still missing (exit 127, host tooling). Direct `tsc --noEmit` in packages/core: no errors; G1 32/32 pass; eslint clean. No code change.

### Re-check 3
`turbo` still missing (exit 127, host tooling). Direct `tsc --noEmit` in packages/core: no errors. G1: one run hit the known audit flake (1 failed/31 passed), rerun 32/32 pass. No code change.
