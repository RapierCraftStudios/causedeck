#!/bin/bash
# Usage: corpus-import.sh <sc|hc> <yearFrom> <yearTo> <maxPages> <maxMB> [court]
DS=$1; YF=$2; YT=$3; MP=$4; MB=$5; COURT=${6:-}
PAYLOAD="{\"dataset\":\"$DS\",\"yearFrom\":$YF,\"yearTo\":$YT,\"maxPages\":$MP,\"maxBytes\":$((MB*1024*1024))${COURT:+,\"court\":\"$COURT\"}}"
CODE='const {pathToFileURL}=await import("node:url"); const m=await import(pathToFileURL(process.cwd()+"/node_modules/@causedeck/core/src/jobs/definitions/corpus-bulk-import.ts").href); const log={info:(o,s)=>console.log("INFO",s,JSON.stringify(o)),warn:(o,s)=>console.log("WARN",s,JSON.stringify(o)),error:(o,s)=>console.log("ERROR",s,JSON.stringify(o)),debug:()=>{}}; const r=await m.runCorpusBulkImport({log}, JSON.parse(process.env.PAYLOAD)); console.log("REPORT", JSON.stringify(r)); process.exit(0);'
cd /opt/causedeck/src/infra/docker
echo "start $(date -u +%FT%TZ) $PAYLOAD"
CAUSEDECK_ENV_FILE=/etc/causedeck/staging.env docker compose -p causedeck-staging -f compose.prod.yml -f compose.legion.yml -f /root/corpus-override.yml --env-file /etc/causedeck/staging.env \
  run --rm -T --no-deps -e PAYLOAD="$PAYLOAD" worker node --import tsx --input-type=module -e "$CODE" </dev/null 2>&1 | grep -E "INFO|WARN|ERROR|REPORT|Error|error" | tail -40
echo "end $(date -u +%FT%TZ)"
