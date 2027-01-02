#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
export TEST_RUNTIME=${1:?runtime image} TEST_FORUM=${2:?forum image} MONIKA_CREDENTIALD_IMAGE=${3:?credentiald image}
export MONIKA_CREDENTIALD_UID=$(id -u) MONIKA_CREDENTIALD_GID=$(id -g)
root=$(mktemp -d)
export TEST_WORKSPACE="$root/workspace" MONIKA_CREDENTIALD_HOME="$root/workspace/monika/runtime/credentiald"
mkdir -p "$TEST_WORKSPACE/monika/runtime" "$root/legacy"
export TEST_KEY=$(head -c32 /dev/urandom|base64) TEST_TOKEN=$(head -c32 /dev/urandom|base64)
cat >"$root/base.yaml" <<'YAML'
services:
  monika:
    image: ${TEST_RUNTIME}
    networks: [default]
    init: true
    volumes: ["${TEST_WORKSPACE}:/workspace:ro", "data:/data"]
    environment:
      MONIKA_AGENTD_HOST: 0.0.0.0
      MONIKA_AGENTD_API_TOKEN: ${TEST_TOKEN}
      MONIKA_AGENTD_SECRET_KEY: ${TEST_KEY}
      PI_OFFLINE: '1'
    healthcheck:
      test: [CMD, curl, -fsS, http://localhost:7724/healthz]
      interval: 2s
      retries: 25
  forum:
    image: ${TEST_FORUM}
    networks: [default]
    init: true
    volumes: ["${TEST_WORKSPACE}:/workspace:ro", "forum:/forum"]
    user: '0:0'
    environment:
      CODEX_FORUM_PORT: '4310'
      CODEX_FORUM_DB: /forum/data.db
      CODEX_FORUM_UPLOADS_DIR: /forum/uploads
      CODEX_FORUM_AGENT_BACKEND: monika-pi
      MONIKA_AGENTD_BASE_URL: http://monika:7724
      MONIKA_AGENTD_API_TOKEN: ${TEST_TOKEN}
    healthcheck:
      test: [CMD, node, -e, "fetch('http://127.0.0.1:4310/readyz').then(r=>process.exit(r.ok?0:1))"]
      interval: 2s
      retries: 25
networks:
  backend:
    internal: true
  default:
    internal: true
volumes:
  data:
  forum:
YAML
# Never reuse the production container name, even with a different project ID.
sed '/container_name:/d; /^  credentiald:/d; /networks: \[credential-egress\]/d' compose.credentiald-checkout.yaml >"$root/mask.yaml"
base() { docker compose --project-directory "$PWD" -p "upgrade-$$" -f "$root/base.yaml" "$@"; }
stack() { base -f "$root/mask.yaml" -f compose.credentiald.yaml "$@"; }
cleanup() {
  if [[ -f $MONIKA_CREDENTIALD_HOME/forum.env ]]; then stack down --remove-orphans -v >/dev/null; fi
  base down --remove-orphans -v >/dev/null
  rm -rf "$root"
}
trap cleanup EXIT
base up -d --no-build --pull never --wait --wait-timeout 90
base exec -T forum node_modules/.bin/tsx -e '
  const {EchsClient}=require("./src/echsClient");
  const client=new EchsClient({baseUrl:process.env.MONIKA_AGENTD_BASE_URL,apiToken:process.env.MONIKA_AGENTD_API_TOKEN});
  client.putSecret("smoke", {name:"Demo",value:"synthetic",tags:[],enabled:true,expiresAt:null}).catch(()=>process.exit(1));'
base exec -T forum node --input-type=module <<'JS'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/forum/data.db');
db.exec(`INSERT INTO identities(id,display_name,kind,created_at,updated_at) VALUES('fixture','Fixture','human','now','now');
  INSERT INTO secrets(id,owner_identity_id,name,tags_json,expires_at,enabled,created_at,updated_at)
  VALUES('smoke','fixture','Demo','[]',NULL,1,'now','now');`);
db.close();
JS
base stop
base cp monika:/data/secrets.json "$root/legacy/secrets.json"
base cp forum:/forum/data.db "$root/legacy/data.db"
printf '%s\n' "$TEST_KEY" >"$root/legacy/key"
cp -a "$root/legacy" "$root/inconsistent"
rm "$root/inconsistent/secrets.json"
if scripts/prepare-credentiald "$root/inconsistent" "$MONIKA_CREDENTIALD_HOME" "$MONIKA_CREDENTIALD_IMAGE" >/dev/null 2>&1; then exit 1; fi
[[ ! -e $MONIKA_CREDENTIALD_HOME ]]
scripts/prepare-credentiald "$root/legacy" "$MONIKA_CREDENTIALD_HOME" "$MONIKA_CREDENTIALD_IMAGE"
if scripts/prepare-credentiald "$root/legacy" "$MONIKA_CREDENTIALD_HOME" "$MONIKA_CREDENTIALD_IMAGE" 2>/dev/null; then exit 1; fi
stack up -d --no-build --pull never --wait --wait-timeout 90
for svc in monika forum; do
  stack exec -T "$svc" node -e 'if(require("node:fs").existsSync("/workspace/monika/runtime/credentiald/keys/root")) process.exit(1)'
done
# Imported values are private until explicitly granted. Only disposable fixtures here.
if stack exec -T monika monika-access run --quiet --stdin demo -- true; then exit 1; fi
stack exec -T credentiald node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const headers = {authorization: 'Bearer ' + readFileSync('/keys/management','utf8').trim(), 'content-type':'application/json'};
const response = await fetch('http://127.0.0.1:7730/v1/grants/smoke', {
  method:'PUT', headers, body:JSON.stringify({alias:'demo', description:'Disposable test'})
});
if (!response.ok) process.exit(1);
JS
stack exec -T monika monika-access secrets describe demo | grep -q demo
stack exec -T monika monika-access run --stdin demo -- python3 -c '
import imaplib, sqlite3, ssl, sys
assert sys.stdin.read() == "synthetic"'
stack exec -T forum node_modules/.bin/tsx -e '
  const {createSecretBroker}=require("./src/secretBroker");
  const broker=createSecretBroker(null,process.env);
  broker.disableSecret("smoke").catch(()=>process.exit(1));'
stack exec -T credentiald node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const headers={authorization:`Bearer ${readFileSync("/keys/management","utf8").trim()}`};
  const r=await fetch("http://127.0.0.1:7730/v1/internal/secrets/smoke",{headers});
  if((await r.json()).enabled!==false)process.exit(1);'
if stack exec -T monika monika-access run --quiet --stdin demo -- true; then exit 1; fi
stack exec -T credentiald sh -eu <<'SH'
export GNUPGHOME=$(mktemp -d)
gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key 'Monika <monika@neosynth.net>' ed25519 cert 1d
primary=$(gpg --with-colons -K | awk -F: '$1=="fpr" {print $10;exit}')
gpg --batch --pinentry-mode loopback --passphrase '' --quick-add-key "$primary" ed25519 sign 1d
export SIGNER=$(gpg --with-colons -K | awk -F: '$1=="fpr" {f=$10} END{print f}')
gpg --batch --armor --export-secret-subkeys "$SIGNER!" > /tmp/sign.key
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const headers={authorization:`Bearer ${readFileSync('/keys/management','utf8').trim()}`};
const body=JSON.stringify({identity:process.env.SIGNER,value:readFileSync('/tmp/sign.key','utf8')});
const response=await fetch('http://127.0.0.1:7730/v1/connections/openpgp',{method:'PUT',headers,body});
if (!response.ok) process.exit(1);
JS
SH
stack exec -T monika sh -eu <<'SH'
monika-access list | grep -q openpgp
cd "$(mktemp -d)"
git init -q
git config user.name Monika
git config user.email monika@neosynth.net
echo example >example
git add example
printf 'managed signing test\n' | monika-access commit
git cat-file commit HEAD | grep -q 'gpgsig -----BEGIN PGP SIGNATURE'
# Exercise the SSH command boundary with a local stand-in. Never use host SSH.
mkdir bin
cat >bin/ssh <<'FAKE'
#!/bin/bash
set -eu
[[ ${*: -2:1} == fixture ]]
exec bash -c "${!#}"
FAKE
chmod +x bin/ssh
export PATH="$PWD/bin:$PATH"
old=$(git rev-parse HEAD)
echo next >>example
git add example
tree=$(git write-tree)
printf 'remote commit\n' | monika-access remote fixture "$PWD" commit "$old" "$tree"
test "$(git rev-parse HEAD^)" = "$old"
test "$(git rev-parse 'HEAD^{tree}')" = "$tree"
git cat-file commit HEAD | grep -q 'gpgsig -----BEGIN PGP SIGNATURE'
if printf stale | monika-access remote fixture "$PWD" commit "$old" "$tree" 2>/dev/null; then exit 1; fi
SH
stack down
base up -d --no-build --pull never --wait --wait-timeout 90
base exec -T monika node --input-type=module -e '
  const headers={authorization:`Bearer ${process.env.MONIKA_AGENTD_API_TOKEN}`};
  const r=await fetch("http://127.0.0.1:7724/v1/internal/secrets/smoke",{headers});
  if((await r.json()).enabled!==true)process.exit(1);'
echo 'Disposable three-service broker upgrade and legacy rollback passed'
