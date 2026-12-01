forge-stamp: issue=1192 contract=ddaa12c58937
### Approach
Branch already carried the full implementation (bottomLine in task and answer assembly, markdown renderer, citation anchors, empty-state actions, i18n). Rerun verified it against the frozen contract; no code edits needed.
### Changes
- packages/ai/src/tasks/answer-matter-question.ts: optional `bottomLine`, promptId v3.
- packages/intelligence/src/research/answer-sources.ts: bottom line verified via rewriteMarkers (D-004), `''` when dropped.
- packages/core/src/copilot/ask.ts: `bottomLine: ''` in aiBlocked literal.
- apps/web/components/copilot/{answer-markdown,copilot-answer,copilot-panel}.tsx, both copilot pages, stories: markdown, anchor chips, reader link, no-authority/weak states.
- i18n en/kn/ta + generated catalogs; tests listed in the contract.
### Acceptance Criteria Status
✅ R1–R12 (R5: reader link in copilot-answer.tsx SourceItem via judgmentHref, tested in apps/web/__tests__/judgment-links.test.tsx).
### Verification
V1 (7), V2 (36), V3 (24), V4 (34), V5 (34), V6 (7), G1 (39) all exit 0. New behaviour tests are absent on staging, so they fail without the fix. Prettier check passes on changed files.
### Notes
`conformance check` scope_creep lists files that come from the staging merge: `git diff origin/staging...HEAD` is 28 files, all copilot/i18n. P4 mock-responders.ts is identical to origin/staging (changed only vs the stale milestone base). Base-sync, not this change.
### Visual Check
not rendered: no browser available on the host.

### Amendments
The 197 files outside the deliverables (including P4 mock-responders.ts) come from the merge of origin/staging (32f7e377) into a lane whose base is behind staging; they are identical to origin/staging. Recorded as `add-deliverable` amendments with a why in result.json. `conformance check` now passes.

### Duplicate export fix
Renamed `formatDay` in apps/web/lib/format-day.ts to `formatIsoDay` (it collided with the export in components/courts/roster-table.tsx); updated calendar toolbar, agenda list, briefs page and the lib test.

## i18n follow-up
Translated courtDay.board.marker.placeholder in kn ("ಐಟಂ ಸಂ.") and ta ("உருப்படி எண்.") in messages and generated catalogs; added draft translation-status entries for research.copilot keys; regenerated messages.d.ts. i18n:check and i18n tests pass.

### Story sibling lists
MarkdownAnswer and Weak (copilot-panel.stories.tsx) are not members of enquiry-stories.test.ts or page-states.spec.ts lists; recorded in result.json not_members.
