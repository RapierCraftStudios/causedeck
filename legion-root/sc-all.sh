#!/bin/bash
# Full Supreme Court load after the 2019-2024 run: decades in reverse, resumable (cursors), stops if disk < 60 GB free inside the VM.
while systemctl is-active -q cd-corpus-sc2019; do sleep 60; done
for range in "2010 2018" "2000 2009" "1990 1999" "1980 1989" "1950 1979"; do
  set -- $range
  avail=$(df --output=avail -BG / | tail -1 | tr -dc 0-9); [ "$avail" -lt 60 ] && { echo "stop: only ${avail}G free"; break; }
  echo "== SC $1-$2 $(date -u +%FT%TZ)"
  /root/corpus-import.sh sc $1 $2 1000000 20480 | grep -E "REPORT|ERROR|FATAL"
done
echo "all done $(date -u +%FT%TZ)"
