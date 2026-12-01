#!/usr/bin/env bash
# WAL archive freshness check (#101), run every minute by a systemd timer through
# `docker compose --profile backup run --rm backup walg-wal-push-check.sh`.
# Writes a heartbeat WAL record first (an idle database writes no WAL, so archive_timeout would
# never switch a segment), then reads pg_stat_archiver. Publishes status/archive.json with
# {checkedAt,lastArchivedAt,ageSeconds,failedCount,ok}; the job reports it as the metric
# walg_last_archive_age_seconds. Prints ALERT and exits 1 when the age exceeds
# WAL_MAX_AGE_SECONDS (default 300, the 5 minute SLO) or archiving has never succeeded, and (#1207)
# when failures follow the last success for longer than WALG_ARCHIVE_FAIL_MINUTES (default 10),
# when archived_count is still 0 more than 10 minutes after Postgres started, or when pg_wal
# exceeds PG_WAL_ALERT_GB (default 20). A failing archive keeps WAL without limit. With archiving
# disabled (archive_command /bin/true, WALG_DISABLED=1 in CI) the check only reports that.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/india-guard.sh
. "$HERE/lib/india-guard.sh"

MAX_AGE="${WAL_MAX_AGE_SECONDS:-300}"
FAIL_MINUTES="${WALG_ARCHIVE_FAIL_MINUTES:-10}"
WAL_ALERT_GB="${PG_WAL_ALERT_GB:-20}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

psql -qAt -c "select pg_logical_emit_message(true, 'causedeck.heartbeat', '')" >/dev/null
IFS='|' read -r age last failed archived failing uptime walbytes enabled < <(psql -qAt -F'|' -c \
  "select coalesce(extract(epoch from now() - last_archived_time)::bigint, -1),
          coalesce(to_char(last_archived_time at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), ''),
          failed_count,
          archived_count,
          case when last_failed_time is not null and last_failed_time > coalesce(last_archived_time, '-infinity')
               then extract(epoch from now() - coalesce(last_archived_time, pg_postmaster_start_time()))::bigint
               else 0 end,
          extract(epoch from now() - pg_postmaster_start_time())::bigint,
          coalesce((select sum(size) from pg_ls_waldir()), 0)::bigint,
          (current_setting('archive_mode') <> 'off' and current_setting('archive_command') not in ('/bin/true', '(disabled)'))
     from pg_stat_archiver")

reasons=()
if [[ "$enabled" == t ]]; then
  [[ "$age" -ge 0 && "$age" -le "$MAX_AGE" ]] || reasons+=("walg_last_archive_age_seconds=$age exceeds $MAX_AGE (failed_count=$failed)")
  [[ "$failing" -le $((FAIL_MINUTES * 60)) ]] || reasons+=("archive failing for ${failing}s since the last success, over ${FAIL_MINUTES} minutes (failed_count=$failed)")
  [[ "$archived" -gt 0 || "$uptime" -le 600 ]] || reasons+=("archived_count=0 ${uptime}s after start")
fi
[[ "$walbytes" -le $((WAL_ALERT_GB * 1073741824)) ]] || reasons+=("pg_wal is $((walbytes / 1073741824)) GB, over PG_WAL_ALERT_GB=$WAL_ALERT_GB")

ok=true
[[ ${#reasons[@]} -eq 0 ]] || ok=false
printf '{"checkedAt":"%s","lastArchivedAt":"%s","ageSeconds":%s,"failedCount":%s,"archivedCount":%s,"failingSeconds":%s,"walBytes":%s,"archiving":%s,"ok":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$last" "$age" "$failed" "$archived" "$failing" "$walbytes" \
  "$([[ "$enabled" == t ]] && echo true || echo false)" "$ok" >"$WORK/archive.json"
put_status status/archive.json "$WORK/archive.json" || echo "could not publish status" >&2

if [[ "$ok" != true ]]; then
  for r in "${reasons[@]}"; do echo "ALERT $r" >&2; done
  exit 1
fi
if [[ "$enabled" != t ]]; then
  echo "ok archiving disabled (archive_command is a no-op); pg_wal=${walbytes} bytes"
  exit 0
fi
echo "ok walg_last_archive_age_seconds=$age"
