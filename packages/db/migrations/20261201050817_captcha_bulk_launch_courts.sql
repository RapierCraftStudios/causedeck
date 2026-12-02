-- Migration 20261201050817_captcha_bulk_launch_courts: data only, hand-written, no schema change.
-- Reviewed-by: Claude (agent, #492)
-- D-053 approves bulk captcha solving for the launch courts (#492): the in-house eCourts solver clears the 90% held-out accuracy bar (packages/fetch captcha-ecourts-accuracy test). This only sets the registry columns; bulk stays dark until the owner sets cleared_at and promotes the captcha.bulk flag, and the kill switch is untouched.
UPDATE "source"
SET "captcha_bulk_cleared" = true, "captcha_bulk_approval_ref" = 'D-053'
WHERE "id" IN (
  'in.tn.madras-hc.chennai:advocate_search',
  'in.ka.karnataka-hc.bengaluru:advocate_search',
  'in.tn.district:advocate_search'
);
