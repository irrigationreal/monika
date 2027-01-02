import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/monika-access.mjs', import.meta.url));
const value = 'disposable/Töken +#"!';
const second = 'disposable file\nvalue';
const authority = 'fixture-operations-token';
const metadata = { alias: 'example', description: 'Disposable login', expiresAt: null };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'test-secret-run-'));
  const preload = join(dir, 'preload.mjs');
  // Keep the real CLI's fixed endpoint and token-file policy intact. Interpose
  // only in this test process, with an isolated HTTP fixture and dummy token.
  writeFileSync(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import assert from 'node:assert/strict';
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => file === '/run/credentiald/operations' ? '${authority}' : read(file, ...args);
    syncBuiltinESMExports();
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      assert.equal(new URL(url).origin, 'http://credentiald:7730');
      assert.equal(options.redirect, 'error');
      return fetch(process.env.FIXTURE_URL + new URL(url).pathname, options);
    };
  `);
  const requests = [];
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== `Bearer ${authority}`) {
      res.writeHead(401).end('{}');
      return;
    }
    if (req.url === '/v1/ops/secrets' && req.method === 'GET') {
      requests.push('list');
      res.end(JSON.stringify({ items: [{ ...metadata, value }] }));
      return;
    }
    if (req.url !== '/v1/ops/checkout' || req.method !== 'POST') {
      res.writeHead(404).end('{}');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { alias } = JSON.parse(Buffer.concat(chunks));
    requests.push(alias);
    const selected = alias === 'example' ? value : alias === 'file-example' ? second : undefined;
    if (selected === undefined) res.statusCode = 403;
    res.end(JSON.stringify(selected === undefined ? { error: value } : { value: selected }));
  });
  const children = new Set();
  t.after(() => {
    for (const child of children) child.kill('SIGTERM');
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function run(args, env = {}) {
    const child = spawn(process.execPath, ['--import', preload, cli, ...args], { env: {
      PATH: process.env.PATH, TMPDIR: dir, MONIKA_CREDENTIALD_URL: 'http://credentiald:7730',
      MONIKA_CREDENTIALD_MANAGEMENT_TOKEN: 'different-fixture-token',
      FIXTURE_URL: `http://127.0.0.1:${server.address().port}`, ...env,
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', data => stdout.push(data));
    child.stderr.on('data', data => stderr.push(data));
    const finished = once(child, 'close').then(([code, signal]) => {
      children.delete(child);
      return { code, signal, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    });
    return { child, finished };
  }
  return { dir, run, requests };
}

const options = { timeout: 10000 };

test('describes only metadata from operational discovery; no show or checkout on lookup', options, async t => {
  const { run, requests } = await fixture(t);
  const list = await run(['secrets', 'list']).finished;
  assert.equal(list.code, 0);
  assert.deepEqual(JSON.parse(list.stdout), { items: [metadata] });
  const describe = await run(['secrets', 'describe', 'example']).finished;
  assert.equal(describe.code, 0);
  assert.deepEqual(JSON.parse(describe.stdout), metadata);
  assert.equal((await run(['secrets', 'describe', 'missing']).finished).code, 1);
  assert.equal((await run(['secrets', 'show', 'example']).finished).code, 1);
  assert.deepEqual(requests, ['list', 'list', 'list']);
});

test('env, stdin and mode-0600 file injection are argv-safe; the file is removed', options, async t => {
  const { run, dir, requests } = await fixture(t);
  const result = await run(['run', '--env', 'PASSWORD=example', '--stdin', 'example', '--file', 'AUTH_FILE=file-example',
    '--', process.execPath, '-e', `
      const { readFileSync, statSync } = require('node:fs');
      const { dirname } = require('node:path');
      const assert = require('node:assert/strict');
      const { PASSWORD, AUTH_FILE } = process.env;
      assert.equal(PASSWORD, readFileSync(0, 'utf8'));
      assert.equal(readFileSync(AUTH_FILE, 'utf8'), ${JSON.stringify(second)});
      assert.equal(statSync(AUTH_FILE).mode & 0o777, 0o600);
      assert.equal(statSync(dirname(AUTH_FILE)).mode & 0o777, 0o700);
      assert.equal(process.env.MONIKA_CREDENTIALD_URL, undefined);
      assert.equal(process.env.MONIKA_CREDENTIALD_MANAGEMENT_TOKEN, undefined);
      assert.equal(process.argv[1], '$(not a shell)');
      console.log(AUTH_FILE);
    `, '$(not a shell)']).finished;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  const file = result.stdout.trim();
  assert.ok(file.startsWith(join(dir, 'monika-secret-')));
  assert.ok(!existsSync(file));
  assert.deepEqual(requests, ['example', 'file-example']);
});

test('filters exact and encoded secrets across chunks on stdout and stderr', options, async t => {
  const { run } = await fixture(t);
  const result = await run(['run', '--env', 'PASSWORD=example', '--', process.execPath, '-e', `
    const value = process.env.PASSWORD;
    const bytes = Buffer.from(value);
    for (const stream of [process.stdout, process.stderr]) stream.write('begin ' + 'x'.repeat(100) + '\\n');
    // Split inside the umlaut, not just between characters.
    const split = bytes.indexOf(0xc3) + 1;
    for (const stream of [process.stdout, process.stderr]) stream.write(bytes.subarray(0, split));
    setTimeout(() => {
      for (const stream of [process.stdout, process.stderr]) {
        stream.write(bytes.subarray(split));
        stream.write(' ' + encodeURIComponent(value) + ' ' + new URLSearchParams([['', value]]).toString().slice(1) +
          ' ' + bytes.toString('base64') + ' ' + bytes.toString('base64url') + ' ' + JSON.stringify(value).slice(1, -1));
        stream.write(' end');
      }
    }, 50);
  `]).finished;
  assert.equal(result.code, 0);
  const expected = `begin ${'x'.repeat(100)}\n${Array(6).fill('[REDACTED]').join(' ')} end`;
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, expected);
});

test('quiet suppresses both streams but retains the exit status', options, async t => {
  const { run } = await fixture(t);
  const result = await run(['run', '--quiet', '--stdin', 'example', '--', process.execPath, '-e', `
    console.log('stdout'); console.error('stderr'); process.exitCode = 23;
  `]).finished;
  assert.deepEqual(result, { code: 23, signal: null, stdout: '', stderr: '' });
  const signaled = await run(['run', '--quiet', '--stdin', 'example', '--', process.execPath, '-e', `
    process.kill(process.pid, 'SIGTERM');
  `]).finished;
  assert.equal(signaled.code, 143);
});

test('validates the whole command first and does not log broker bodies or launch on checkout failure', options, async t => {
  const { run, requests, dir } = await fixture(t);
  for (const args of [
    ['--env', 'PASSWORD=example', '--env', 'NOT_OK=not=an-alias'],
    ['--env', 'PASSWORD=example', '--file', 'PASSWORD=file-example'],
    ['--stdin', 'example', '--stdin', 'file-example'],
    ['--env', 'MONIKA_CREDENTIALD_URL=example'],
    ['--env', 'PASSWORD=EXAMPLE'],
    ['--quiet'],
  ]) assert.equal((await run(['run', ...args, '--', process.execPath, '-e', '']).finished).code, 1);
  assert.equal((await run(['run', '--env', 'PASSWORD=example', '--', process.execPath, '-e', ''], { NODE_DEBUG: 'child_process' }).finished).code, 1);
  assert.deepEqual(requests, []);
  const result = await run(['run', '--file', 'AUTH_FILE=file-example', '--stdin', 'missing', '--',
    process.execPath, '-e', `console.log('must-not-run')`]).finished;
  assert.deepEqual(requests, ['file-example', 'missing']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes(value));
  assert.deepEqual(readdirSync(dir), ['preload.mjs']);
});

test('removes private files on spawn failure and wrapper termination', options, async t => {
  const { run, dir } = await fixture(t);
  const failure = await run(['run', '--file', 'AUTH_FILE=file-example', '--', join(dir, 'nonexistent')]).finished;
  assert.equal(failure.code, 1);
  assert.deepEqual(readdirSync(dir), ['preload.mjs']);
  const { child, finished } = run(['run', '--file', 'AUTH_FILE=file-example', '--', process.execPath, '-e', `
    process.on('SIGTERM', () => {}); // Exercise escalation for a stubborn child.
    // Emit enough to observe startup even with a redaction lookbehind.
    console.log('child ready' + '.'.repeat(200));
    setInterval(() => {}, 1000);
  `]);
  const [startup] = await once(child.stdout, 'data');
  assert.match(startup.toString(), /child ready/);
  const secretDir = readdirSync(dir).find(name => name.startsWith('monika-secret-'));
  assert.ok(secretDir);
  assert.ok(existsSync(join(dir, secretDir, 'AUTH_FILE')));
  child.kill('SIGTERM');
  const terminated = await finished;
  assert.equal(terminated.code, 143);
  assert.deepEqual(readdirSync(dir), ['preload.mjs']);
});
