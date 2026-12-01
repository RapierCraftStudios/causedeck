#!/bin/sh
# Image ENTRYPOINT (#1207): validate the WAL-G key, then hand over to the official entrypoint.
# With WALG_DISABLED=1 (CI smoke only) the preflight exits 10 and archive_command becomes a no-op,
# so archive_mode=on never runs a command that fails on every segment. Replicas use
# replica-entrypoint.sh instead and never archive.
set -eu

case "${1:-}" in
  postgres)
    rc=0
    sh /usr/local/bin/walg-preflight.sh || rc=$?
    case "$rc" in
      0) ;;
      10) set -- "$@" -c archive_command=/bin/true ;;
      *) exit "$rc" ;;
    esac
    ;;
esac
exec docker-entrypoint.sh "$@"
