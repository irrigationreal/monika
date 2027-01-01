#!/usr/bin/env node
import { remoteGit } from './monika-remote.mjs';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const endpoint = process.env.MONIKA_CREDENTIALD_URL;
const self = fileURLToPath(import.meta.url);
const [action, ...args] = process.argv.slice(2);
function check(ok) { if (!ok) throw Error('Invalid input'); }
function headers() {
  return { authorization: `Bearer ${readFileSync('/run/credentiald/operations', 'utf8').trim()}` };
}
async function invoke(name, data) {
  const response = await fetch(`${endpoint}/v1/ops/${name}`, {
    redirect: 'error', headers: { ...headers(), 'content-type': 'application/json' },
    method: data ? 'POST' : 'GET', body: data && JSON.stringify(data), signal: AbortSignal.timeout(45000),
  });
  check(response.ok);
  return response.json();
}
function git(...args) { return execFileSync('git', args, { encoding: 'utf8' }).trim(); }
function remote() {
  const match = /^(?:git@([^:]+):|https:\/\/([^/]+)\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(git('remote','get-url','origin'));
  check(match);
  const host = match[1] || match[2];
  check(host === 'github.com' || host === (process.env.CREDENTIALD_FORGEJO_HOST || 'git.irrigate.cc'));
  return { kind: host === 'github.com' ? 'github' : 'forgejo', repo: match[3] };
}
async function run(program, argv) {
  const child = spawn(program, argv, { stdio: 'inherit' });
  const [status] = await once(child, 'exit');
  process.exitCode = status ?? 1;
}
async function transfer() {
  const { kind, repo } = remote();
  const branch = args[0] || git('branch','--show-current');
  check(args.length <= 1 && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(branch) && git("check-ref-format","--branch",branch) === branch);
  const nonce = randomBytes(24).toString('hex');
  const server = createServer((req, res) => {
    const prefix = `/${nonce}/`;
    if (!req.url.startsWith(prefix)) { res.writeHead(404).end(); return; }
    const path = req.url.slice(prefix.length);
    const service = action === 'push' ? 'git-receive-pack' : 'git-upload-pack';
    if (path !== service && path !== `info/refs?service=${service}`) { res.writeHead(400).end(); return; }
    const proxy = request(`${endpoint}/v1/ops/git/${kind}/${repo}.git/${path}`, {
      headers: headers(), method: req.method, signal: AbortSignal.timeout(185000),
    }, response => {
      res.writeHead(response.statusCode, { 'content-type': response.headers['content-type'] || 'text/plain' });
      response.on('error', () => res.destroy()).pipe(res);
    });
    proxy.on('error', () => res.destroy());
    req.pipe(proxy);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/${nonce}`;
    const refspec = action === 'push' ? `HEAD:refs/heads/${branch}` : `refs/heads/${branch}:refs/remotes/origin/${branch}`;
    await run('git', ['-c','http.proxy=', '-c','http.followRedirects=false',action,url,refspec]);
  } finally { server.close(); }
}
async function main() {
  check(endpoint === 'http://credentiald:7730');
  if (action === 'remote') {
    const message = args[2] === 'commit' ? readFileSync(0, 'utf8') : '';
    return remoteGit(args, message, commit => invoke('sign', { commit }), self);
  }
  if (action === '--status-fd=2' || action === '-bsau') {
    const commit = readFileSync(0).toString('base64');
    const { signature, created } = await invoke('sign', { commit });
    process.stdout.write(signature);
    process.stderr.write(`${created}\n`);
  } else if (action === 'commit') {
    check(args.length === 0);
    const { items } = await invoke('list');
    const signer = items.find(item => item.kind === 'openpgp');
    check(signer);
    await run('git', ['-c','gpg.format=openpgp','-c',`gpg.openpgp.program=${self}`, 'commit', `-S${signer.identity}`, '-F', '-']);
  } else if (action === 'push' || action === 'fetch') await transfer();
  else if (action === 'list') console.log(JSON.stringify(await invoke('list')));
  else if (action === 'forge') {
    const input = JSON.parse(readFileSync(0,'utf8'));
    const result = await invoke('forge', input.repo && input.kind ? input : { ...input, ...remote() });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } else if (action === 'ssh') {
    check(args.length === 1 && /^[a-zA-Z0-9][\w.@-]+$/.test(args[0]));
    const dir = mkdtempSync('/tmp/monika-ssh-');
    try {
      const key = `${dir}/id`;
      execFileSync('ssh-keygen', ['-q','-t','ed25519','-N','','-f',key]);
      const publicKey = readFileSync(`${key}.pub`,'utf8').split(' ').slice(0,2).join(' ');
      const { certificate } = await invoke('certificate', { publicKey });
      writeFileSync(`${key}-cert.pub`,certificate);
      await run('ssh', ['-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','BatchMode=yes','-i',key,'--',args[0]]);
    } finally { rmSync(dir,{ recursive:true, force:true }); }
  } else throw Error('Unknown command');
}
main().catch(() => {
  console.error('Managed operation failed. Check enrollment, input and target. Reconcile any remote mutation before retrying.');
  process.exitCode = 1;
});
