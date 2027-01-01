#!/usr/bin/env bash
set -euo pipefail
# All identities are disposable and created inside a networkless container.
docker run --rm --network none --entrypoint sh --tmpfs /tmp:mode=1777 --read-only -i "${1:?image}" -eu <<'SH'
export GNUPGHOME=$(mktemp -d)
gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key 'Monika <monika@neosynth.net>' ed25519 cert 1d
primary=$(gpg --with-colons -K | awk -F: '$1=="fpr" {print $10;exit}')
gpg --batch --pinentry-mode loopback --passphrase '' --quick-add-key "$primary" ed25519 sign 1d
export SIGNER=$(gpg --with-colons -K | awk -F: '$1=="fpr" {f=$10} END{print f}')
gpg --batch --armor --export-secret-subkeys "$SIGNER!" > /tmp/sign.key
ssh-keygen -q -t ed25519 -N '' -f /tmp/ca
ssh-keygen -q -t ed25519 -N '' -f /tmp/user
node --input-type=module <<'JS'
import { certify, signCommit } from './operations.mjs';
import { readFileSync,writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const entry={ identity:process.env.SIGNER, value:readFileSync('/tmp/sign.key','utf8') };
const identity='Monika <monika@neosynth.net> 1700000000 +0000';
const raw=Buffer.from(`tree ${'1'.repeat(40)}\nauthor ${identity}\ncommitter ${identity}\n\nexample\n`);
assert.throws(()=>signCommit(entry,{commit:'AAAA'}));
const signed=signCommit(entry,{commit:raw.toString('base64')});
assert.ok(signed.created.endsWith(entry.identity));
writeFileSync('/tmp/commit',raw);
writeFileSync('/tmp/sig',signed.signature);
const publicKey=readFileSync('/tmp/user.pub','utf8').split(' ').slice(0,2).join(' ');
const {certificate}=certify({identity:'fixture',value:readFileSync('/tmp/ca','utf8')},{publicKey});
writeFileSync('/tmp/user-cert.pub',certificate);
JS
gpg --batch --verify /tmp/sig /tmp/commit
ssh-keygen -Lf /tmp/user-cert.pub | grep -w fixture
SH
