# /today bundle report (#1256)

Status: the first-load gate is in place; the measured contributor table needs a production build, which only CI runs.

## How to produce the report

After `pnpm --filter @causedeck/web build`, `pnpm --filter @causedeck/web bundle:budget` prints, for `/w/[slug]/today`:

- the largest initial chunks (gzip) and the total against `TODAY_FIRST_LOAD_BUDGET_BYTES` (home 180 KB + shell delta 42 KB, nothing raised);
- the existing home, shell, route and service-worker checks.

`pnpm --filter @causedeck/web analyze` gives the module-level breakdown for a chunk. To name the commit that added a contributor, run `git log --format='%h %ad %s' --date=short -S'<import>' -- <file>` on the module the analyzer shows.

The total is now a ship gate in `.github/workflows/ci.yml` ("Web bundle budget"), so growth of /today's first load fails the PR rather than waiting for the report-only Lighthouse job (`.github/workflows/e2e.yml`, nightly / `full-ci`).

## Findings from source (no build available in the lane)

| Suspect                                                                                        | Evidence                                                               | Verdict                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Whole locale catalog sent to the client by the root layout (`app/layout.tsx`, `getMessages()`) | en catalog is 305 KB in `packages/i18n/src/generated/messages/en.json` | Scoping by top-level namespace saves < 1 KB: 452 files read `useTranslations`/`useMessages`, and they reference every top-level namespace except `home` and `draftingTemplates` (938 B). Only per-route provider scoping would help; it is not safe without a build to measure. Rejected here. |
| Shell client graph (`components/shell/*`)                                                      | Overlays, offline sync and the shortcuts dialog are already lazy       | No static evidence of a new eager import                                                                                                                                                                                                                                                       |
| `/today` board and pulse card                                                                  | `_court-day/render-board.tsx`, `_pov/load-pulse-card.tsx`              | Needs the chunk list                                                                                                                                                                                                                                                                           |

## Still open

R2 (/today under budget) and R3 (every audited URL >= 0.95) need the contributor table from a CI build before a fix can be chosen; the lane cannot run `next build`, the analyzer or Lighthouse. Per-page numbers and follow-up issues are filed once the job reports.
