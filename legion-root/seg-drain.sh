#!/bin/bash
# Drains the redact + segment backlog in 1000-judgment batches while the corpus import runs.
cd /opt/causedeck/src/infra/docker
export CODE='const {pathToFileURL}=await import("node:url"); const d=process.cwd()+"/node_modules/@causedeck/core/src/jobs/definitions/"; const r=await import(pathToFileURL(d+"corpus-redact.ts").href); const s=await import(pathToFileURL(d+"corpus-segment.ts").href); const log={info:(o,m)=>console.log("INFO",m,JSON.stringify(o)),warn:(o,m)=>console.log("WARN",m,JSON.stringify(o)),error:(o,m)=>console.log("ERROR",m,JSON.stringify(o)),debug:()=>{}}; for(let i=0;i<20;i++){ const a=await r.runCorpusRedact({log},{batch:500}); const b=await s.runCorpusSegment({log},{batch:500}); console.log("DRAIN",JSON.stringify({redact:a,segment:b})); if(!b.remaining && !(a.remaining)) {console.log("DRAIN-EMPTY"); break;} } process.exit(0);'
while true; do
  out=$(CAUSEDECK_ENV_FILE=/etc/causedeck/staging.env timeout 3600 docker compose -p causedeck-staging -f compose.prod.yml -f compose.legion.yml --env-file /etc/causedeck/staging.env run --rm -T --no-deps -e CODE worker sh -c 'node --max-old-space-size=2048 --import tsx --input-type=module -e "$CODE"' </dev/null 2>&1)
  echo "$out" | grep -E '^DRAIN|ERROR' | tail -3 | sed "s/^/$(date -u +%FT%TZ) /"
  echo "$out" | grep -q DRAIN-EMPTY && sleep 600
done
