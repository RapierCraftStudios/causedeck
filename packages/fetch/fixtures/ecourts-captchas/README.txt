Real eCourts captchas for the first-try accuracy gate (#492, D-053).

Source: the public eCourts services search page (services.ecourts.gov.in), image endpoint only,
collected by `pnpm --filter @causedeck/fetch captcha:collect` (one request per 2s, hard cap, kill-switch
aware; it never solves or submits anything and reads no case content).

Labels: each `ec-NNNN.png` has a sibling `ec-NNNN.txt` with the six characters, read by an agent from
the image. Glyphs in these captchas are warped, overlapped or blotted, so a label can be wrong where
a glyph is ambiguous (for example b/h, l/1, c/e). Treat the labels as best effort.

Status: 34 samples, far short of the 500 the bar needs. Measured with `captcha:train` (26 train, 8
held out): the template engine skips every training sample (noise lines join the glyphs, so the glyph
count never matches the label) and reads 0 of 34 (0.0%). It returns null and never guesses, so the
solver chain would go to the paid tier. The 90% bar is NOT met; the test only enforces it once the
set holds 500 samples. Next steps: grow the set with `captcha:collect`, label it, and replace or
extend the segmentation (tone-band line removal: the glyphs are a lighter grey than the noise lines).

`templates.json` (written by `captcha:train`) is absent until a training run reads at least one glyph.
