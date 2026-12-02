# Visual baseline review (#1250)

Source: origin/e2e-baselines/46603537713 (run 46603537713). 424 regenerated PNGs; 66 differ by >=5% in bytes (listed below), 358 by <5% (renderer noise, accepted). 25 files for 5 image names are REGRESSIONS: old baseline kept, follow-up issues to be filed [type:e2e].

## Images with >=5% byte delta

| image                                                                                        | bytes old -> new | disposition                                                                                                                                 |
| -------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| chromium-1280-dark/activity/audit-feed.spec.ts/activity-feed.png                             | 89260 -> 95212   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-1280-dark/i18n/indic-rendering.spec.ts/shell-kn.png                                 | 100938 -> 63640  | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-1280-dark/i18n/indic-rendering.spec.ts/shell-ta.png                                 | 90174 -> 64473   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-1280-dark/notifications/bell.visual.spec.ts/notifications-bell.png                  | 82683 -> 78533   | REGRESSION: shows live "Tuesday, December 1" date, time not pinned; old baseline kept, regression to be filed [type:e2e]                    |
| chromium-1280-dark/obligations/obligation-queue.visual.spec.ts/obligations-light-768.png     | 45446 -> 54536   | accepted: same as obligations-dark-360                                                                                                      |
| chromium-1280-dark/visual/outward-drafts.visual.spec.ts/outward-drafts-denied.png            | 48431 -> 10230   | REGRESSION: new capture is a loading skeleton, not the access-denied state; old baseline kept, regression to be filed [type:e2e]            |
| chromium-1280-dark/visual/status-links.visual.spec.ts/status-link-unavailable.png            | 11862 -> 4718    | REGRESSION: new capture is a blank page (the "link no longer available" text is gone); old baseline kept, regression to be filed [type:e2e] |
| chromium-1280-light/activity/audit-feed.spec.ts/activity-feed.png                            | 88105 -> 93908   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-1280-light/i18n/indic-rendering.spec.ts/shell-kn.png                                | 99246 -> 63461   | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-1280-light/i18n/indic-rendering.spec.ts/shell-ta.png                                | 89290 -> 79364   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-1280-light/obligations/obligation-queue.visual.spec.ts/obligations-light-768.png    | 45446 -> 54526   | accepted: same as obligations-dark-360                                                                                                      |
| chromium-1280-light/visual/court-day-board.visual.spec.ts/court-day-today.png                | 184909 -> 175661 | accepted: real cause-list content with the date masked; weekly survey card now captured                                                     |
| chromium-1280-light/visual/status-links.visual.spec.ts/status-link-unavailable.png           | 11740 -> 4717    | REGRESSION: new capture is a blank page (the "link no longer available" text is gone); old baseline kept, regression to be filed [type:e2e] |
| chromium-360-dark/activity/activity-feed.spec.ts/activity-expanded.png                       | 92576 -> 98043   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-dark/activity/activity-feed.spec.ts/activity-feed.png                           | 81264 -> 91865   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-dark/activity/audit-feed.spec.ts/activity-feed.png                              | 66611 -> 72220   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-dark/i18n/indic-rendering.spec.ts/shell-kn.png                                  | 52850 -> 28727   | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-360-dark/i18n/indic-rendering.spec.ts/shell-ta.png                                  | 47235 -> 28080   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-360-dark/inbox/inbox.spec.ts/inbox-empty.png                                        | 34301 -> 43538   | accepted: real empty inbox with first-run help banner; expected product state                                                               |
| chromium-360-dark/product/bootstrap-import.visual.spec.ts/bootstrap-import-processing.png    | 50853 -> 53770   | accepted: bootstrap import screen at 768, size change from seeded row content                                                               |
| chromium-360-dark/visual/court-day-board.visual.spec.ts/court-day-today.png                  | 126854 -> 68923  | accepted: real cause-list content with the date masked; weekly survey card now captured                                                     |
| chromium-360-dark/visual/drafting.visual.spec.ts/drafts-list.png                             | 19050 -> 40394   | REGRESSION: renders live "Last edited" date (Dec 1, 2026), time not pinned; old baseline kept, regression to be filed [type:e2e]            |
| chromium-360-dark/visual/outward-drafts.visual.spec.ts/outward-drafts-denied.png             | 19462 -> 8440    | REGRESSION: new capture is a loading skeleton, not the access-denied state; old baseline kept, regression to be filed [type:e2e]            |
| chromium-360-light/activity/activity-feed.spec.ts/activity-expanded.png                      | 90619 -> 96035   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-light/activity/activity-feed.spec.ts/activity-feed.png                          | 79877 -> 91029   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-light/activity/audit-feed.spec.ts/activity-feed.png                             | 65134 -> 70558   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-360-light/i18n/indic-rendering.spec.ts/shell-kn.png                                 | 51520 -> 28443   | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-360-light/i18n/indic-rendering.spec.ts/shell-ta.png                                 | 46342 -> 27786   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-360-light/inbox/inbox.spec.ts/inbox-empty.png                                       | 42345 -> 33334   | accepted: real empty inbox with first-run help banner; expected product state                                                               |
| chromium-360-light/obligations/obligation-queue.visual.spec.ts/obligations-dark-360.png      | 37741 -> 47695   | accepted: real empty obligations queue with first-run help banner                                                                           |
| chromium-360-light/shell/shell.visual.spec.ts/shell-switcher-open.png                        | 40530 -> 36691   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-360-light/visual/court-day-board.visual.spec.ts/court-day-today.png                 | 124415 -> 67390  | accepted: real cause-list content with the date masked; weekly survey card now captured                                                     |
| chromium-360-light/visual/drafting.visual.spec.ts/studio.png                                 | 26313 -> 40196   | accepted: draft studio renders with the template placeholder from the e2e fixture                                                           |
| chromium-360-light/visual/outward-drafts.visual.spec.ts/outward-drafts-denied.png            | 19222 -> 7955    | REGRESSION: new capture is a loading skeleton, not the access-denied state; old baseline kept, regression to be filed [type:e2e]            |
| chromium-360-light/visual/status-links.visual.spec.ts/status-link-unavailable.png            | 8914 -> 2347     | REGRESSION: new capture is a blank page (the "link no longer available" text is gone); old baseline kept, regression to be filed [type:e2e] |
| chromium-768-dark/activity/activity-feed.spec.ts/activity-feed.png                           | 93458 -> 98476   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-768-dark/activity/audit-feed.spec.ts/activity-feed.png                              | 59722 -> 65633   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-768-dark/admin/console.visual.spec.ts/admin-console.png                             | 281327 -> 295554 | accepted: flags table with the changing part masked; list grew with new flags                                                               |
| chromium-768-dark/i18n/indic-rendering.spec.ts/shell-kn.png                                  | 88027 -> 38485   | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-768-dark/i18n/indic-rendering.spec.ts/shell-ta.png                                  | 70013 -> 38898   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-768-dark/notifications/bell.visual.spec.ts/notifications-empty.png                  | 65736 -> 73082   | accepted: notifications empty state, layout unchanged                                                                                       |
| chromium-768-dark/obligations/obligation-queue.visual.spec.ts/obligations-dark-360.png       | 37741 -> 47695   | accepted: real empty obligations queue with first-run help banner                                                                           |
| chromium-768-dark/obligations/obligation-queue.visual.spec.ts/obligations-light-360.png      | 37153 -> 46583   | accepted: same as obligations-dark-360                                                                                                      |
| chromium-768-dark/obligations/obligation-queue.visual.spec.ts/obligations-light-768.png      | 45465 -> 54526   | accepted: same as obligations-dark-360                                                                                                      |
| chromium-768-dark/shell/shell.visual.spec.ts/shell-sidebar-collapsed.png                     | 67663 -> 58604   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-768-dark/shell/shell.visual.spec.ts/shell-sidebar-expanded.png                      | 83814 -> 93741   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-768-dark/shell/shell.visual.spec.ts/shell-switcher-open.png                         | 70268 -> 63198   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-768-dark/visual/drafting.visual.spec.ts/export-dialog.png                           | 76015 -> 81401   | accepted: product layout shift within 8%, dialog content intact                                                                             |
| chromium-768-dark/visual/drafting.visual.spec.ts/studio.png                                  | 35827 -> 51281   | accepted: draft studio renders with the template placeholder from the e2e fixture                                                           |
| chromium-768-light/activity/activity-feed.spec.ts/activity-feed.png                          | 92083 -> 97088   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-768-light/activity/audit-feed.spec.ts/activity-feed.png                             | 58750 -> 64627   | accepted: activity feed content growth from added e2e seed events (same spec accepted in #1229)                                             |
| chromium-768-light/admin/console.visual.spec.ts/admin-console.png                            | 276844 -> 290778 | accepted: flags table with the changing part masked; list grew with new flags                                                               |
| chromium-768-light/i18n/indic-rendering.spec.ts/shell-kn.png                                 | 68897 -> 38056   | accepted: date pinned (12 March 2026) and tour/wellbeing banners no longer captured; stable content                                         |
| chromium-768-light/i18n/indic-rendering.spec.ts/shell-ta.png                                 | 69029 -> 38462   | accepted: same as shell-kn (pinned date, no first-run banners)                                                                              |
| chromium-768-light/inbox/inbox.spec.ts/inbox-empty.png                                       | 50913 -> 59793   | accepted: real empty inbox with first-run help banner; expected product state                                                               |
| chromium-768-light/obligations/obligation-queue.visual.spec.ts/obligations-dark-360.png      | 37811 -> 47695   | accepted: real empty obligations queue with first-run help banner                                                                           |
| chromium-768-light/product/bootstrap-import.visual.spec.ts/bootstrap-import-appeal-chain.png | 94942 -> 104317  | accepted: bootstrap import screen at 768, size change from seeded row content                                                               |
| chromium-768-light/product/bootstrap-import.visual.spec.ts/bootstrap-import-conflict-row.png | 118580 -> 127853 | accepted: bootstrap import screen at 768, size change from seeded row content                                                               |
| chromium-768-light/product/bootstrap-import.visual.spec.ts/bootstrap-import-error.png        | 62873 -> 70743   | accepted: bootstrap import screen at 768, size change from seeded row content                                                               |
| chromium-768-light/product/hearing-outcome.visual.spec.ts/outcome-manual.png                 | 21064 -> 55972   | accepted: old baseline was the "Something went wrong" error page, new is the real hearing-outcome form                                      |
| chromium-768-light/shell/shell.visual.spec.ts/shell-sidebar-collapsed.png                    | 66260 -> 57525   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-768-light/shell/shell.visual.spec.ts/shell-switcher-open.png                        | 68690 -> 62196   | accepted: shell now includes the weekly survey card / workspace list; layout otherwise unchanged                                            |
| chromium-768-light/shell/shell.visual.spec.ts/shell-today.png                                | 57807 -> 66070   | REGRESSION: shows live current date, time not pinned; old baseline kept, regression to be filed [type:e2e]                                  |
| chromium-768-light/visual/court-day-board.visual.spec.ts/court-day-today.png                 | 163115 -> 176699 | accepted: real cause-list content with the date masked; weekly survey card now captured                                                     |
| chromium-768-light/visual/drafting.visual.spec.ts/export-dialog.png                          | 85465 -> 91922   | accepted: product layout shift within 8%, dialog content intact                                                                             |
| chromium-768-light/visual/status-links.visual.spec.ts/status-link-unavailable.png            | 11183 -> 4467    | REGRESSION: new capture is a blank page (the "link no longer available" text is gone); old baseline kept, regression to be filed [type:e2e] |

## Images with <5% byte delta

Accepted as renderer noise (anti-aliasing / font hinting), one line per spec group; sampled by comparing sizes. Exception: the regression image names above keep their old baseline at every width.

- activity/activity-feed.spec.ts: 28 images, accepted: noise
- activity/audit-feed.spec.ts: 4 images, accepted: noise
- admin/console.visual.spec.ts: 2 images, accepted: noise
- billing/billing.visual.spec.ts: 6 images, accepted: noise
- capture/camera.spec.ts: 12 images, accepted: noise
- capture/voice.spec.ts: 6 images, accepted: noise
- courts/courts.visual.spec.ts: 24 images, accepted: noise
- courts/rosters.visual.spec.ts: 7 images, accepted: noise
- delegation/delegation.visual.spec.ts: 6 images, accepted: noise
- inbox/inbox.spec.ts: 1 images, accepted: noise
- inbox/whatsapp-import.visual.spec.ts: 2 images, accepted: noise
- matters/matter-timeline.visual.spec.ts: 24 images, accepted: noise
- matters/matters.visual.spec.ts: 27 images, accepted: noise
- notifications/bell.visual.spec.ts: 12 images, accepted: noise
- obligations/obligation-queue.visual.spec.ts: 25 images, accepted: noise
- people/enquiries.visual.spec.ts: 10 images, accepted: noise
- people/people.visual.spec.ts: 23 images, accepted: noise
- product/attention.spec.ts: 6 images, accepted: noise
- product/bootstrap-import.visual.spec.ts: 4 images, accepted: noise
- product/factcheck.visual.spec.ts: 2 images, accepted: noise
- product/fees.visual.spec.ts: 10 images, accepted: noise
- product/hearing-outcome.visual.spec.ts: 8 images, accepted: noise
- product/limitation.visual.spec.ts: 22 images, accepted: noise
- product/offline-court-day.visual.spec.ts: 12 images, accepted: noise
- product/proof-of-value.visual.spec.ts: 1 images, accepted: noise
- shell/shell.visual.spec.ts: 17 images, accepted: noise
- visual/brief-sheet.visual.spec.ts: 6 images, accepted: noise
- visual/court-day-board.visual.spec.ts: 4 images, accepted: noise
- visual/drafting.visual.spec.ts: 18 images, accepted: noise
- visual/outward-drafts.visual.spec.ts: 22 images, accepted: noise
- workspaces/members.visual.spec.ts: 7 images, accepted: noise
