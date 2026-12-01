# Staging runs 2026-12-01: court-day cache perf (#753) and bge-m3 embed service (#1120)

## #753: R6 (warm-cache `court_day_cache` render p95 < 300 ms): not measured

No valid measurement was obtained, so R6 is neither met nor missed.

- k6 v2.4.0 (`grafana/k6`, container `ops-k6`, `--network host`, 512 MB, 1 CPU) ran a scaled-down copy of
  `e2e/perf/k6/scenarios/morning-court.ts` (the group tag and thresholds unchanged; 5 to 10 virtual users for
  2 minutes, then 2 virtual users for 2 minutes) against `http://127.0.0.1:13000`. The staging data has the two demo
  workspaces (`demo-chennai-solo`, `demo-bengaluru-chamber`) but not the e2e workspace `chennai-solo`, which was
  dropped from the user list for the run.
- Every run measured the redirect to `/sign-in`, not the court-day render: the reported p95 values (637, 292 and 297 ms)
  come with median 11 to 13 ms and a 100% non-200 rate on `/today` (checked with a `redirect: 0` counter). Reasons
  found, none of them a staging fault:
  1. The magic link in the Mailpit message points at the public host (`https://archlinux.tail4dc289.ts.net`), which
     answers 502 from Legion; the link has to be rewritten to the local base URL.
  2. The session cookie is `Secure` and k6 does not send it over plain http, so it has to be attached by hand.
  3. After the first attempts Better Auth rate-limited the magic-link endpoint (429), which also stopped later curl-based
     attempts.
- This k6 build has no global `URL`, so `e2e/perf/guard.ts` (`new URL(...)`) throws "not a URL" before any request; it
  needed a local shim for the run.
- One authenticated request made with curl after a successful sign-in (cold, first request) returned 200 in 4.4 s;
  that is a single cold sample, not a p95.
- The scenario also reported `cross_tenant_leaks` of 13 to 15 per run. These came from unauthenticated virtual users:
  the probe counts any answer other than 403 or 404, and a signed-out request is answered with a 307 redirect. They are not
  evidence of a tenant leak, but they show the probe cannot tell a redirect from a leak; it should treat a redirect to
  `/sign-in` separately.

To get a valid number: sign in with a link rewritten to the local base URL, send the `Secure` session cookie explicitly,
keep the sign-ins under the rate limit (one per workspace), and use the full `morning-court.ts` only on a host that can
take 100 users (the staging web container is capped at 384 MB).

## #1120 (R11 of #1198): self-hosted bge-m3 embeddings enabled on staging

- Before: `EMBED_PROVIDER=mock`; `BGE_M3_URL=http://embed:8080`, `ALLOW_PREVIEW_SELF_HOSTED_EMBED=true` and
  `ADMIN_ENV_LABEL=staging` were already set. The `causedeck-embed` container had been stopped since 2026-11-26
  (exit 137, not OOM-killed) and was attached to a Docker network that no longer existed, so it could not start.
- Memory check before: 18.9 GB available in the `causedeck` distro (needed at least 6 GB after the start).
- The container was recreated (not part of the compose files) from the same image `causedeck-embed:bge-m3-int8`,
  same model volume `causedeck-embed-models`, on `causedeck-staging_data` with the alias `embed`, capped at 1.8 GB
  memory (3.6 GB with swap), 2 CPUs (it had 8) and `THREADS=2` (it had 5).
- `GET /health` 200 (`Xenova/bge-m3`, 1024 dimensions); `POST /embed` of two texts (English and Hindi) returned two
  1024-dimension vectors in 446 ms. Memory in use 1.17 to 1.43 GB of the 1.76 GB cap, available memory stayed above
  17 GB, no OOM kill.
- `EMBED_PROVIDER` changed to `bge-m3` in `/etc/causedeck/staging.env` (backup `staging.env.bak-20261201-embed`);
  `docker compose up -d` recreated api, web, worker and admin only. All containers healthy 5 minutes later (the worker took about
  3 minutes), `pg_stat_archiver` archiving (archived 1725, the one old failure unchanged), and a `system.corpus.embed` job was
  running with the embed container at its 2-CPU cap. C: free 71.2 GB.
