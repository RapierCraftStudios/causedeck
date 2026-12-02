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
manifest.json).

Engine: tone-aware ink mask (the commonest non-background tone is the glyph; darker strokes drawn over
the text are dropped, then a 3x3 opening removes thin noise), segmentation by recognition (cut candidates
at valleys of the column ink profile, dynamic programming over exactly six glyphs), 8x12 ink grid plus
shape cues, class score = mean of the two nearest templates. Measured by `captcha:train`: held-out
first-try accuracy 94.4% (136/144; 435 train, 144 held out, every 4th sample); other splits: 95.7%
(every 5th) and 90.7% (every 3rd). The 90% bar is met; the accuracy test checks the held-out split only
and that `templates.json` (`trainedOn`) never saw it.

Retrain: `pnpm --filter @causedeck/fetch captcha:train` rewrites `templates.json` (about 1 MB) from the
non-held-out samples.

`templates.json` is written by `captcha:train` and committed; without it the engine returns null.
