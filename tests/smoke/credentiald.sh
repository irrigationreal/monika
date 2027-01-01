#!/usr/bin/env bash
set -euo pipefail
image=${1:?image required}
volume=$(docker volume create)
name="credentiald-test-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || :
  docker volume rm "$volume" >/dev/null
}
trap cleanup EXIT
# No host state, shared network or published ports.
args=(--network none -v "$volume:/scratch")
docker run --rm "${args[@]}" --user root --entrypoint sh "$image" -ec '
  mkdir /scratch/data /scratch/keys
  node -e "for(const name of [\"root\",\"management\"]) require(\"node:fs\").writeFileSync(\"/scratch/keys/\"+name,require(\"node:crypto\").randomBytes(32).toString(\"base64\"))"
  chown -R node:node /scratch
'
args+=(--entrypoint sh)
run() {
  docker run --rm "${args[@]}" --user root "$image" -ec '
    ln -s /scratch/keys /keys; ln -s /scratch/data /data
    exec su -s /bin/sh node -c "node main.mjs $1"
  ' sh "$1"
}
run init
run verify
docker run -d --name "$name" "${args[@]}" --user root "$image" -ec '
  ln -s /scratch/keys /keys; ln -s /scratch/data /data
  exec su -s /bin/sh node -c "exec node main.mjs"
' >/dev/null
docker exec --user node "$name" node --input-type=module -e '
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  const headers = {authorization: `Bearer ${readFileSync("/keys/management")}`};
  const url = "http://127.0.0.1:7730/v1/internal/secrets/smoke";
  const body = JSON.stringify({name:"demo",tags:[],enabled:true,expires_at:null,value:"synthetic"});
  assert.equal((await fetch(url,{headers,method:"PUT",body})).status,200);
  assert.equal((await (await fetch(url,{headers})).json()).value,undefined);
'
docker stop -t 3 "$name" >/dev/null
run verify | grep -F 'Verified records: 1'
