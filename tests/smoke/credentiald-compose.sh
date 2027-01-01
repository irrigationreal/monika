#!/usr/bin/env bash
# Disposable overlay rehearsal, no production Compose project, checkout mounts or ports.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
root=$(mktemp -d)
export MONIKA_CREDENTIALD_HOME="$root"
export MONIKA_CREDENTIALD_IMAGE=${1:?image required}
export MONIKA_CREDENTIALD_UID=$(id -u) MONIKA_CREDENTIALD_GID=$(id -g)
mkdir "$root/keys" "$root/data"
head -c 32 /dev/urandom | base64 > "$root/keys/root"
head -c 32 /dev/urandom | base64 > "$root/keys/management"
printf 'MONIKA_CREDENTIALD_MANAGEMENT_TOKEN=%s\n' "$(cat "$root/keys/management")" > "$root/forum.env"
cat > "$root/base.yaml" <<'YAML'
services:
  forum:
    image: ${MONIKA_CREDENTIALD_IMAGE}
    entrypoint: [node]
YAML
stack() { docker compose --project-directory "$PWD" -p "credentiald-smoke-$$" -f "$root/base.yaml" -f compose.credentiald.yaml "$@"; }
cleanup() { stack down -v; rm -rf "$root"; }
trap cleanup EXIT
stack run --rm --no-deps credentiald init
stack up -d --wait --no-build credentiald
stack run --rm --no-deps forum --input-type=module -e '
  import assert from "node:assert/strict";
  const url = process.env.MONIKA_CREDENTIALD_BASE_URL + "/v1/internal/secrets/smoke";
  const headers = {authorization:`Bearer ${process.env.MONIKA_CREDENTIALD_MANAGEMENT_TOKEN}`};
  const body = JSON.stringify({value:"temporary",name:"demo",tags:[],enabled:true,expires_at:null});
  assert.equal((await fetch(url,{method:"PUT",headers,body})).status,200);
  assert.equal((await (await fetch(url,{headers})).json()).name,"demo");'
stack stop credentiald
cp "$root/data/credentials.db" "$root/snapshot"
mv "$root/snapshot" "$root/data/credentials.db"
stack run --rm --no-deps credentiald verify | grep -F 'Verified records: 1'
