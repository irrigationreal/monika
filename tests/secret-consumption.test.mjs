// Exercise the real CLI, broker and encrypted store with disposable identities.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openStore } from '../services/credentiald/store.mjs';
import { managementServer } from '../services/credentiald/server.mjs';

const token = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');

test('runtime grant: private, discoverable, usable, rotated, revoked', async t => {
  const store = openStore(':memory:', randomBytes(32), { initialize: true });
  const management = token(), operations = token();
  const server = managementServer(store, management, operations);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); store.close(); });
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  async function manage(path, body) {
    const response = await fetch(`${endpoint}/v1/${path}`, {
      method: body ? 'PUT' : 'DELETE', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${management}`, 'content-type': 'application/json' },
    });
    assert.ok(response.ok, `${path}: ${response.status}`);
    await response.text();
  }
  // Substitute the mount in the test process only, without a production override.
  const preload = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => file === '/run/credentiald/operations'
      ? '${operations}' : read(file, ...args);
    syncBuiltinESMExports();
    const request = globalThis.fetch;
    globalThis.fetch = (url, options) => request('${endpoint}' + new URL(url).pathname, options);`;
  const cli = (...args) => promisify(execFile)(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'bin/monika-access.mjs', ...args,
  ], { env: { MONIKA_CREDENTIALD_URL: 'http://credentiald:7730', PATH: process.env.PATH }, timeout: 10000 });
  const put = value => manage('internal/secrets/demo', {
    name: 'Private name', tags: [], expires_at: null, enabled: true, value,
  });
  const first = token(), next = token();
  await put(first);
  assert.doesNotMatch((await cli('secrets', 'list')).stdout, /demo|Private name/);
  const consume = () => cli('run', '--stdin', 'mail', '--', process.execPath, '-e',
    `const value = require('node:fs').readFileSync(0);
     console.log(require('node:crypto').createHash('sha256').update(value).digest('hex'));
     process.stderr.write(value);`);
  await assert.rejects(consume());
  await manage('grants/demo', { alias: 'mail', description: 'Test mailbox' });
  assert.match((await cli('secrets', 'describe', 'mail')).stdout, /Test mailbox/);
  for (const value of [first, next]) {
    if (value === next) await put(next);
    const { stdout, stderr } = await consume();
    assert.equal(stdout.trim(), digest(value));
    assert.ok(!stderr.includes(value));
  }
  await manage('grants/demo');
  await assert.rejects(consume());
  assert.doesNotMatch((await cli('secrets', 'list')).stdout, /mail/);
});
