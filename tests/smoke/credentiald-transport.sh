#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# Only loopback, no upstream credentials and no production DNS.
docker run --rm -i --network none --add-host credentiald:127.0.0.1 --add-host github.com:127.0.0.1 \
  --add-host api.github.com:127.0.0.1 -v "$PWD/services/credentiald:/broker:ro" \
  --entrypoint bash "${1:?runtime image required}" -eu <<'SH'
cd /tmp
mkdir -p /run/credentiald
head -c 32 /dev/urandom | base64 >/run/credentiald/operations
openssl req -new -newkey rsa:2048 -nodes -x509 -days 1 -subj /CN=github.com \
  -addext 'subjectAltName=DNS:github.com,DNS:api.github.com' -keyout server.key -out server.crt 2>/dev/null
export NODE_EXTRA_CA_CERTS=/tmp/server.crt MONIKA_CREDENTIALD_URL=http://credentiald:7730
git init -q --bare /tmp/git/team/project.git
cat >/tmp/fixture.mjs <<'JS'
import { createServer } from 'node:https';
import { readFileSync,writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { managementServer } from '/broker/server.mjs';
import { openStore } from '/broker/store.mjs';
import { randomBytes } from 'node:crypto';
const store = openStore(':memory:',randomBytes(32),{initialize:true});
store.configure('github',{identity:'demo',value:'disposable-token'});
const server = createServer({key:readFileSync('server.key'),cert:readFileSync('server.crt')}, async (req,res)=>{
  if (req.headers.host==='api.github.com' && req.url==='/repos/team/project' && req.headers.authorization==='Bearer disposable-token') {
    res.writeHead(200,{'content-type':'application/json'}).end('{"id":42}'); return;
  }
  if (req.headers.authorization !== `Basic ${Buffer.from('demo:disposable-token').toString('base64')}`) {
    res.writeHead(401).end(); return;
  }
  const chunks=[];
  for await (const chunk of req) chunks.push(chunk);
  const input=Buffer.concat(chunks);
  const [path,query='']=req.url.split('?');
  const env={...process.env,GIT_PROJECT_ROOT:'/tmp/git',GIT_HTTP_EXPORT_ALL:'1',REMOTE_USER:'demo',
    PATH_INFO:path,QUERY_STRING:query,REQUEST_METHOD:req.method,CONTENT_TYPE:req.headers['content-type']||'',CONTENT_LENGTH:String(input.length)};
  const raw=execFileSync('git',['http-backend'],{env,input});
  const split=raw.indexOf('\r\n\r\n');
  const type=/Content-Type: ([^\r\n]+)/i.exec(raw.subarray(0,split).toString())[1];
  res.writeHead(200,{'content-type':type}).end(raw.subarray(split+4));
});
server.listen(443,'127.0.0.1',()=>managementServer(store,'m'.repeat(40),readFileSync('/run/credentiald/operations','utf8').trim()).listen(7730,'127.0.0.1',()=>writeFileSync('/tmp/ready','1')));
JS
node fixture.mjs &
pid=$!
trap 'kill "$pid"' EXIT
for _ in $(seq 1 50); do test ! -f /tmp/ready || break; sleep .1; done
test -f /tmp/ready
git init -q -b topic local
cd local
git remote add origin git@github.com:team/project.git
git -c user.email=demo@example.com -c user.name=Demo commit -qm demo --allow-empty --no-gpg-sign
printf '{"action":"repo"}' | monika-access forge | grep '"id":42'
monika-access push topic
head=$(git rev-parse HEAD)
test "$(git --git-dir=/tmp/git/team/project.git rev-parse refs/heads/topic)" = "$head"
git init -q ../other
cd ../other
git remote add origin https://github.com/team/project.git
monika-access fetch topic
test "$(git rev-parse origin/topic)" = "$head"
echo 'Authenticated Git and forge fixture passed'
SH
