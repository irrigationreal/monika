import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEncryptedSecretStore } from '../agentd/src/secret-store.mjs';
import { openStore } from './store.mjs';
import { managementServer } from './server.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'credentiald-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'credentials.db');
  const key = randomBytes(32);
  const store = openStore(file, key, { initialize: true });
  return { file, key, store, source: join(dir, 'secrets.json') };
}
const metadata = { name: 'test', tags: [], expires_at: null, enabled: true };

test('legacy migration is atomic, non-destructive, verified and refuses replay', t => {
  const { file, key, store, source } = setup(t);
  const oldKey = randomBytes(32);
  const legacy = createEncryptedSecretStore({ key: oldKey, path: source });
  legacy.put('one', 'synthetic-value', metadata);
  legacy.put('two', 'another', { ...metadata, expires_at: '2000-01-01T00:00:00Z' });
  legacy.disable('one');
  const original = readFileSync(source);
  const corrupt = JSON.parse(original);
  corrupt.records.two.tag = 'invalid';
  writeFileSync(source, JSON.stringify(corrupt));
  assert.throws(() => store.importLegacy(source, oldKey));
  assert.equal(store.verify(), 0);
  writeFileSync(source, original);
  assert.throws(() => store.importLegacy(source, key));
  assert.equal(store.importLegacy(source, oldKey), 2);
  assert.deepEqual(readFileSync(source), original);
  assert.throws(() => store.importLegacy(source, oldKey));
  store.close();
  assert.equal(readFileSync(file).includes('synthetic-value'), false);
  assert.throws(() => openStore(file, oldKey));
  const reopened = openStore(file, key);
  for (const id of ['one', 'two']) assert.deepEqual(reopened.metadata(id), legacy.metadata(id));
  reopened.close();
});

test('forum management protocol, no plaintext readback, disable and delete', async t => {
  const { store } = setup(t);
  const token = randomBytes(32).toString('base64');
  const server = managementServer(store, token);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); store.close(); });
  const url = `http://127.0.0.1:${server.address().port}/v1/internal/secrets/test`;
  const call = (method, value) => fetch(url, {
    method, headers: { authorization: `Bearer ${token}` },
    body: value ? JSON.stringify({ ...metadata, value }) : undefined,
  });
  assert.equal((await fetch(url)).status, 401);
  for (const value of ['synthetic-value', 'replacement']) {
    const response = await call('PUT', value);
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes(value), false);
    assert.equal((await (await call('GET')).text()).includes(value), false);
  }
  await call('PATCH');
  assert.equal((await (await call('GET')).json()).enabled, false);
  await call('DELETE');
  assert.equal((await (await call('GET')).json()).found, false);
});
