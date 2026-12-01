#!/bin/sh
# WAL-G key preflight (#1207). POSIX sh; runs from entrypoint.sh before Postgres starts with
# archive_mode=on. A key that does not match WALG_LIBSODIUM_KEY_TRANSFORM makes every wal-push panic,
# and Postgres then keeps every WAL segment forever (no setting bounds it), so refuse to start.
#
# Exit codes: 0 key is valid; 10 archiving is explicitly disabled (WALG_DISABLED=1: CI smoke only);
# 1 refuse to start. Messages go to stderr and never contain key material.
#   hex     64 [0-9a-fA-F] characters, one trailing newline allowed (openssl rand -hex 32)
#   base64  text that decodes to 32 bytes
#   none    exactly 32 raw bytes
set -eu

KEY="${WALG_LIBSODIUM_KEY_PATH:-}"
TRANSFORM="${WALG_LIBSODIUM_KEY_TRANSFORM:-none}"

die() {
  echo "walg-preflight: refusing to start: $1" >&2
  exit 1
}

if [ "${WALG_DISABLED:-0}" = "1" ]; then
  echo "walg-preflight: WARNING WALG_DISABLED=1: WAL archiving is OFF, archive_command is a no-op. This stack has NO backups and no point-in-time recovery (CI only, never production)." >&2
  exit 10
fi

if [ -z "$KEY" ] || [ "$KEY" = "/dev/null" ] || [ ! -s "$KEY" ]; then
  die "no WAL-G key at '${KEY:-<unset>}' (empty or /dev/null). Provide a key file ($TRANSFORM transform; generate with: openssl rand -hex 32) or set WALG_DISABLED=1 for CI. A failing archive keeps WAL without limit."
fi

size=$(wc -c <"$KEY" | tr -d ' ')
case "$TRANSFORM" in
  hex)
    body=$size
    if [ "$size" -eq 65 ]; then
      [ "$(tail -c 1 "$KEY" | od -An -tx1 | tr -d ' \n')" = "0a" ] || die "key file '$KEY' with transform hex must be exactly 64 hex characters [0-9a-fA-F] and at most one trailing newline (openssl rand -hex 32)"
      body=64
    fi
    if [ "$body" -ne 64 ] || [ "$(head -c 64 "$KEY" | tr -d '0-9a-fA-F' | wc -c | tr -d ' ')" -ne 0 ]; then
      die "key file '$KEY' with transform hex must be exactly 64 hex characters [0-9a-fA-F] and at most one trailing newline (openssl rand -hex 32), found $size bytes or non-hex bytes"
    fi
    ;;
  base64)
    decoded=$(base64 -d <"$KEY" 2>/dev/null | wc -c | tr -d ' ') || decoded=0
    [ "$decoded" -eq 32 ] || die "key file '$KEY' with transform base64 must decode to exactly 32 bytes (openssl rand -base64 32), decoded $decoded"
    ;;
  none)
    [ "$size" -eq 32 ] || die "key file '$KEY' with transform none must be exactly 32 raw bytes, found $size"
    ;;
  *)
    die "unsupported WALG_LIBSODIUM_KEY_TRANSFORM '$TRANSFORM' (expected hex, base64 or none)"
    ;;
esac
echo "walg-preflight: key file '$KEY' matches transform $TRANSFORM" >&2
