forge-stamp: issue=1192 contract=8ee3b76ea586
### Approach
Rerun: verified the existing branch work against the contract; no code changes needed. Conformance and precheck pass.
### Changes
- packages/ai answer-matter-question.ts: optional bottomLine, promptId v3.
- packages/intelligence answer-sources.ts: bottom line verified against cited passages (D-004).
- packages/core copilot/ask.ts: passes bottomLine through.
- apps/web copilot components/pages/stories: markdown rendering (sanitised), linked [n] markers scrolling to sources, bottom line, empty states with actions.
- i18n research strings (en/kn/ta).
### Acceptance Criteria Status
R1-R10 ✅ (apps/web/components/copilot/copilot-answer.tsx, answer-markdown.tsx, copilot-panel.tsx; packages/ai/src/tasks/answer-matter-question.ts; answer-sources.ts). R11, R12 guidance, delivered.
### Verification
V1-V6 and G1 pass via `forgedock conformance check`. Regression tests are in the listed test files.
### Notes
Open PR #1200 targets staging, not milestone/legal-copilot-v1; needs retargeting by a human (no GitHub access here). No env vars.

## Stale-list follow-up
MarkdownAnswer and Weak (copilot-panel.stories.tsx) are not members of enquiry-stories.test.ts or page-states.spec.ts lists; recorded in result.json not_members.

## Merge fix
Base added a #1193 progress-stream test rendering CopilotPanel without the new required `workspaceSlug` prop (semantic conflict, typecheck TS2741). Added `workspaceSlug="demo"` in apps/web/__tests__/copilot.test.tsx. The turbo exit 127 was PATH only (turbo is in node_modules/.bin).

## Merge fix (re-check)
The failure was `turbo: command not found` (exit 127), a PATH problem rather than a code problem. Rerun via `pnpm turbo`: the typecheck of packages other than web/api passes. The web and api turbo tasks were OOM-killed (137/134) on the shared host, so `tsc --noEmit` was run directly for apps/web and apps/api with a larger heap. Both exit 0 with no errors. No source change was needed.

## Merge-check fix (typecheck exit 127)
No code conflict: `turbo: command not found` was PATH only. Ran `pnpm exec turbo run typecheck --filter=...[0534ba58] --concurrency=1` with NODE_OPTIONS=--max-old-space-size=6144 (web tsc OOMs at default heap): 23/23 tasks pass. No source change needed.

## Merge-check fix (typecheck exit 127, again)
Still `turbo: command not found` (PATH only; turbo lives in node_modules/.bin). `pnpm exec turbo run typecheck --filter=...[0534ba58]` passes 23/23. No source change.

## Merge-check fix (typecheck exit 127, third time)
Still `turbo: command not found` (PATH only). `pnpm exec turbo run typecheck --filter=...[a8f7f69f] --concurrency=1`: 19/23 pass, web OOM'd at default heap (exit 134); `tsc --noEmit` in apps/web with --max-old-space-size=6144 exits 0. No source change.

### Post-merge typecheck
The merged tree has no type errors. The reported exit 127 was `turbo` missing from the check's PATH. Via `pnpm exec turbo`, the scoped typecheck ran 19 of 23 tasks green; `@causedeck/web#typecheck` was OOM-killed (137). Run alone with `NODE_OPTIONS=--max-old-space-size=6144`, `tsc --noEmit` in apps/web exits 0. No source change was needed.

### Re-check (base 59d79a05)
Same result: exit 127 is `turbo` missing from PATH. `pnpm exec turbo` typecheck: 19/23 green, web OOM-killed (137); `tsc --noEmit` in apps/web with `--max-old-space-size=4096` exits 0. No source change.

## Re-check 2026-12-02
Failure was `turbo: command not found` (exit 127), environmental. `pnpm exec turbo run typecheck --filter=...[59d79a05] --concurrency=1` passes 23/23 (parallel runs OOM-killed). No source change.

### Post-merge recheck (base 59d79a05)
Exit 127 was `turbo` missing from the check's PATH, not a code fault. `pnpm exec turbo run typecheck --filter='...[59d79a05…]'` (NODE_OPTIONS=--max-old-space-size=6144) passes 23/23. V1-V6 and G1 pass via `forgedock conformance check`. No source change.

## Typecheck re-check
The failure was `turbo: command not found` (exit 127, PATH only). Via `pnpm exec turbo`, the scoped typecheck passes (23/23). No code change.
