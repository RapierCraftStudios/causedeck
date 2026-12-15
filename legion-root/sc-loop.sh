#!/bin/bash
# Full Supreme Court load, one year at a time, newest first. Each year is retried (cursors resume) until
# a run reports a REPORT line with inserted=0, or 8 attempts. A run that dies (OOM) still keeps its progress.
sed -i 's/memory: 2560m/memory: 5120m/; s/--max-old-space-size=2048/--max-old-space-size=4096/' /root/corpus-override.yml
for y in $(seq 2003 -1 1950); do
  for a in 1 2 3 4 5 6 7 8; do
    out=$(/root/corpus-import-verbose.sh sc $y $y 1000000 20480 2>&1)
    rep=$(echo "$out" | grep -oE '"inserted":[0-9]+' | tail -1)
    n=$(docker exec causedeck-staging-postgres-1 psql -U causedeck -d causedeck -tAc "select count(*) from judgment where source_id='aws-open-data-sc'")
    echo "$(date -u +%FT%TZ) year=$y attempt=$a ${rep:-died} total=$n"
    [ "$rep" = '"inserted":0' ] && break
    [ -n "$rep" ] && echo "$out" | grep -q '"budgetReached":false' && break
  done
  avail=$(df --output=avail -BG / | tail -1 | tr -dc 0-9); [ "$avail" -lt 60 ] && { echo "stop: only ${avail}G free"; break; }
done
echo "ALL DONE $(date -u +%FT%TZ)"
