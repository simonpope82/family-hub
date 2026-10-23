#!/usr/bin/env bash
# Step 3: copy local data to the Render env vars and redeploy (needs RENDER_API_KEY).
# Sends data/data.json -> FAMILY_DATA_JSON and data/school-import/*.json -> SCHOOL_IMPORTS_JSON. Never touches the password vars.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"; S="${RENDER_SERVICE:-srv-db59vurrjlhs73cuhbr0}"
mkdir -p "$DIR/private/render-secret-files"
cp "$DIR/data/data.json" "$DIR/private/render-secret-files/family-data.json"
node -e 'const fs=require("fs"),p=require("path"),d=process.argv[1];const o={};for(const f of fs.readdirSync(d).filter(f=>f.endsWith(".json")))o[f]=JSON.parse(fs.readFileSync(p.join(d,f)));fs.writeFileSync(process.argv[2],JSON.stringify(o))' "$DIR/data/school-import" "$DIR/private/render-secret-files/school-imports.json"
for pair in FAMILY_DATA_JSON:family-data.json SCHOOL_IMPORTS_JSON:school-imports.json; do
  T=$(mktemp); node -e 'console.log(JSON.stringify({value:require("fs").readFileSync(process.argv[1],"utf8")}))' "$DIR/private/render-secret-files/${pair#*:}" > "$T"
  curl -sf -o /dev/null -X PUT -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' --data @"$T" "https://api.render.com/v1/services/$S/env-vars/${pair%%:*}"; rm -f "$T"; echo "updated ${pair%%:*}"
done
curl -sf -o /dev/null -X POST -H "Authorization: Bearer $RENDER_API_KEY" -H 'Content-Type: application/json' -d '{}' "https://api.render.com/v1/services/$S/deploys" && echo "deploy started"
