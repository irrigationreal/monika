#!/usr/bin/env node
import { remoteGit } from './monika-remote.mjs';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { debuglog } from 'node:util';

const endpoint = process.env.MONIKA_CREDENTIALD_URL;
const self = fileURLToPath(import.meta.url);
const [action, ...args] = process.argv.slice(2);
function check(ok) { if (!ok) throw Error('Invalid input'); }
function headers() {
  return { authorization: `Bearer ${readFileSync('/run/credentiald/operations', 'utf8').trim()}` };
}
async function invoke(name, data, signal) {
  const timeout = AbortSignal.timeout(45000);
  const response = await fetch(`${endpoint}/v1/ops/${name}`, {
    redirect: 'error', headers: { ...headers(), 'content-type': 'application/json' },
    method: data ? 'POST' : 'GET', body: data && JSON.stringify(data),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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
const secretAlias = /^[a-z][a-z0-9_-]{0,63}$/;
const brokerEnv = name => name.startsWith('MONIKA_CREDENTIALD_');

async function discoverSecrets([command, alias, ...extra]) {
  check(extra.length === 0 && ((command === 'list' && alias === undefined) ||
    (command === 'describe' && typeof alias === 'string' && secretAlias.test(alias))));
  const { items } = await invoke('secrets');
  check(Array.isArray(items));
  const metadata = items.map(({ alias, description, expiresAt }) => {
    check(typeof alias === 'string' && secretAlias.test(alias) && typeof description === 'string' &&
      (expiresAt === null || typeof expiresAt === 'string'));
    return { alias, description, expiresAt };
  });
  const result = command === 'list' ? { items: metadata } : metadata.find(item => item.alias === alias);
  check(result);
  console.log(JSON.stringify(result));
}

function parseSecretRun(argv) {
  const separator = argv.indexOf('--');
  check(separator > 0 && separator + 1 < argv.length && argv[separator + 1] !== '');
  const variables = new Map();
  let stdin;
  let quiet = false;
  for (let i = 0; i < separator; i++) {
    const option = argv[i];
    if (option === '--quiet') {
      check(!quiet);
      quiet = true;
      continue;
    }
    check(i + 1 < separator);
    const value = argv[++i];
    if (option === '--stdin') {
      check(stdin === undefined && secretAlias.test(value));
      stdin = value;
    } else {
      check(option === '--env' || option === '--file');
      const [name, alias, ...rest] = value.split('=');
      check(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) && !brokerEnv(name) && !variables.has(name) &&
        rest.length === 0 && typeof alias === 'string' && secretAlias.test(alias));
      variables.set(name, { option, alias });
    }
  }
  check(stdin !== undefined || variables.size > 0);
  return { variables, stdin, quiet, command: argv.slice(separator + 1) };
}

function redactionPatterns(values) {
  const strings = new Set();
  for (const value of values) {
    if (!value) continue;
    const bytes = Buffer.from(value);
    // Use the same replacement of unpaired surrogates as when writing UTF-8 to the child.
    const uri = encodeURIComponent(bytes.toString());
    const form = new URLSearchParams([['', bytes.toString()]]).toString().slice(1);
    for (const variant of [value, uri, form, JSON.stringify(value).slice(1, -1),
      bytes.toString('base64'), bytes.toString('base64url')]) strings.add(variant);
  }
  return [...strings].map(s => Buffer.from(s)).sort((a, b) => b.length - a.length);
}

const redacted = Buffer.from('[REDACTED]');
function writeOutput(target, bytes, signal) {
  if (!bytes.length || signal.aborted) return;
  return new Promise((resolve, reject) => {
    const cancel = () => resolve();
    signal.addEventListener('abort', cancel, { once: true });
    target.write(bytes, error => {
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    });
  });
}

async function filterOutput(source, target, patterns, signal) {
  let tail = Buffer.alloc(0);
  // Leave enough bytes to recognize a value split across reads. Filter bytes,
  // not strings, so a read boundary inside a UTF-8 character is safe too.
  const keep = Math.max(0, (patterns[0]?.length ?? 1) - 1);
  const flush = async (chunk, end = false) => {
    const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    const safe = Math.max(0, data.length - (end ? 0 : keep));
    if (!safe) { tail = data; return; }
    let cursor = 0;
    const output = [];
    const positions = patterns.map(pattern => data.indexOf(pattern));
    while (cursor < safe) {
      let earliest = safe;
      let selected = -1;
      for (const [i, pattern] of patterns.entries()) {
        if (positions[i] >= 0 && positions[i] < cursor) positions[i] = data.indexOf(pattern, cursor);
        if (positions[i] >= 0 && positions[i] < earliest) {
          earliest = positions[i];
          selected = i;
        }
      }
      output.push(data.subarray(cursor, earliest));
      if (selected === -1) { cursor = safe; break; }
      output.push(redacted);
      cursor = earliest + patterns[selected].length;
    }
    tail = data.subarray(cursor);
    await writeOutput(target, Buffer.concat(output), signal);
  };
  for await (const chunk of source) if (!signal.aborted) await flush(chunk);
  if (!signal.aborted) await flush(Buffer.alloc(0), true);
}

async function secretRun(argv) {
  const { variables, stdin, quiet, command: [program, ...programArgs] } = parseSecretRun(argv);
  // Node's child_process debug output prints the complete environment before spawn.
  check(!debuglog('child_process').enabled);
  const cancellation = new AbortController();
  const signal = cancellation.signal;
  const detached = process.platform !== 'win32' && (stdin !== undefined || !process.stdin.isTTY);
  let dir;
  let child;
  let completed;
  let timer;
  let failed = true;
  const relay = name => {
    if (!child?.pid) return;
    // The child (or its process group) may already have exited.
    try { process.kill(detached ? -child.pid : child.pid, name); } catch {}
  };
  const signalStatus = name => 128 + (constants.signals[name] ?? 0);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
  const handlers = signals.map(name => () => {
    if (signal.aborted) return;
    cancellation.abort(name);
    relay(name);
    if (child?.pid) timer = setTimeout(() => {
      relay('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, 1500).unref();
  });
  signals.forEach((name, i) => process.on(name, handlers[i]));
  try {
    const values = new Map();
    const aliases = new Set([...variables.values()].map(entry => entry.alias));
    if (stdin !== undefined) aliases.add(stdin);
    for (const alias of aliases) {
      const { value } = await invoke('checkout', { alias }, signal);
      check(typeof value === 'string');
      values.set(alias, value);
    }
    signal.throwIfAborted();
    const patterns = quiet ? [] : redactionPatterns(values.values());
    const env = Object.create(null);
    for (const [name, value] of Object.entries(process.env)) if (!brokerEnv(name)) env[name] = value;
    for (const [name, { option, alias }] of variables) {
      const value = values.get(alias);
      if (option === '--file') {
        dir ??= mkdtempSync(join(tmpdir(), 'monika-secret-'));
        env[name] = join(dir, name);
        writeFileSync(env[name], value, { mode: 0o600, flag: 'wx' });
      } else {
        check(!value.includes('\0'));
        env[name] = value;
      }
    }
    child = spawn(program, programArgs, { env, detached, shell: false,
      stdio: [stdin === undefined ? 'inherit' : 'pipe', quiet ? 'ignore' : 'pipe', quiet ? 'ignore' : 'pipe'] });
    completed = once(child, 'close');
    if (child.stdin) {
      // A command may exit without reading its whole input; still return its exit status.
      child.stdin.on('error', () => {});
      child.stdin.end(values.get(stdin));
    }
    const tasks = [completed];
    if (!quiet) {
      // Backpressure and broken outer pipes are handled by writeOutput's callback.
      for (const target of [process.stdout, process.stderr]) target.on('error', () => {});
      tasks.push(filterOutput(child.stdout, process.stdout, patterns, signal), filterOutput(child.stderr, process.stderr, patterns, signal));
    }
    const [[status, childSignal]] = await Promise.all(tasks);
    failed = false;
    process.exitCode = signal.aborted ? signalStatus(signal.reason) : status ?? signalStatus(childSignal);
  } catch (error) {
    if (!signal.aborted) throw error;
    process.exitCode = signalStatus(signal.reason);
  } finally {
    clearTimeout(timer);
    try {
      if (signal.aborted || failed) {
        relay('SIGKILL');
        child?.stdout?.destroy();
        child?.stderr?.destroy();
      }
      await completed?.catch(() => {});
    } finally {
      signals.forEach((name, i) => process.off(name, handlers[i]));
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }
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
  else if (action === 'secrets') await discoverSecrets(args);
  else if (action === 'run') await secretRun(args);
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
