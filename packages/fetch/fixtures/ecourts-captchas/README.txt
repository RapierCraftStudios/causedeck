Real eCourts captchas for the first-try accuracy gate (#492, D-053).

Source: the public eCourts services search page (services.ecourts.gov.in), image endpoint only,
collected by `pnpm --filter @causedeck/fetch captcha:collect` (one request per 2s, hard cap, kill-switch
aware; it never solves or submits anything and reads no case content).

Labels: each `ec-NNNN.png` has a sibling `ec-NNNN.txt` with the six characters, read by an agent from
the image. Glyphs in these captchas are warped, overlapped or blotted, so a label can be wrong where
a glyph is ambiguous (for example b/h, l/1, c/e). Treat the labels as best effort.

Status (2026-12-02): 579 labelled samples. ec-0001..0034 are the original lane samples; ec-0035..0579
were collected by `captcha:collect` (direct fetch, 2 s interval, fresh session per image) and labelled
by an agent from contact sheets; 41 unreadable ones were excluded. A blind re-read of 54 random samples
(10%) found 0 disagreements (same reader, so ambiguous-glyph errors are not independent; see
manifest.json). Measured: with no templates the engine reads 0/579 (returns null); after `captcha:train`
(435 train, 144 held out) the held-out first-try accuracy is 63.9%. The 90% bar is NOT met, so the
accuracy test (which binds from 500 samples) fails by design until the engine improves; D8 stays
withheld. `templates.json` is not committed. Next step: better segmentation for the light-grey
noisy variant (about 1 in 4 images has curved or diagonal lines and a lighter tone).

`templates.json` (written by `captcha:train`) is absent until a training run reads at least one glyph.
