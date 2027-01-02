import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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
  const unavailable = await fetch(new URL('/v1/ops/secrets', url), { headers: { authorization: `Bearer ${token}` } });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'operations_unconfigured' });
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

test('separate management, operational discovery, revoked access and ordinary secrets', async t => {
  const { store } = setup(t);
  const admin = randomBytes(32).toString('hex');
  const runtime = randomBytes(32).toString('hex');
  const server = managementServer(store, admin, runtime);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); store.close(); });
  const call = (token, path, method = 'GET', input) => fetch(`http://127.0.0.1:${server.address().port}/v1/${path}`, {
    headers: { authorization: `Bearer ${token}` }, method, body: input && JSON.stringify(input),
  });
  store.put('personal', { ...metadata, value: 'private' });
  const entry = { identity: 'demo', value: 'synthetic-token' };
  assert.equal((await call(runtime,'connections/github','PUT',entry)).status,401);
  assert.equal((await call(admin,'ops/list')).status,401);
  assert.equal((await call(admin,'connections/github','PUT',entry)).status,200);
  const list = await (await call(runtime,'ops/list')).json();
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].identity,'demo');
  assert.equal('value' in list.items[0],false);
  assert.equal(store.verify(),1);
  assert.equal((await call(admin,'connections/github','DELETE')).status,200);
  assert.throws(() => store.use('github','forge'));
  assert.equal(JSON.stringify(await (await call(admin,'connections')).json()).includes(entry.value),false);
});

test('upgrades an existing credentiald database atomically, without granting imported access', t => {
  const dir = mkdtempSync(join(tmpdir(), 'credentiald-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'credentials.db');
  const key = randomBytes(32);
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE secrets(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE activity(sequence INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, operation TEXT NOT NULL, id TEXT NOT NULL);`);
  function insert(id, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(id));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    db.prepare('INSERT INTO secrets VALUES (?,?)').run(id, JSON.stringify({
      iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64'),
    }));
  }
  insert(':check', 'credentiald-v1');
  insert('legacy', { ...metadata, value: 'legacy-credential' });
  insert('connection:github', { identity: 'demo', value: 'legacy-managed-token' });
  db.close();

  assert.throws(() => openStore(file, randomBytes(32)));
  const rolledBack = new DatabaseSync(file);
  assert.equal(rolledBack.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(rolledBack.prepare("SELECT name FROM sqlite_schema WHERE name='general_grants'").get(), undefined);
  rolledBack.close();

  const store = openStore(file, key);
  assert.equal(store.verify(), 1);
  assert.equal(store.connections()[0].identity, 'demo');
  assert.deepEqual(store.availableGrants(), []);
  assert.equal(store.checkout('legacy'), null);
  assert.equal(store.grant('legacy', { alias: 'legacy-demo', description: 'sealed fixture description' }), null);
  for (let i = 0; i < 51; i++) assert.deepEqual(store.checkout('legacy-demo'), { value: 'legacy-credential' });
  store.close();

  const snapshot = join(dir, 'restore.db');
  const bytes = readFileSync(file);
  for (const text of ['legacy-credential', 'legacy-demo', 'sealed fixture description']) assert.ok(!bytes.includes(text));
  writeFileSync(snapshot, bytes);
  const restored = openStore(snapshot, key);
  assert.equal(restored.verify(), 1);
  assert.deepEqual(restored.availableGrants(), [{ alias: 'legacy-demo', description: 'sealed fixture description', expiresAt: null }]);
  assert.equal(restored.checkoutHistory().length, 50);
  restored.close();

  const corrupted = new DatabaseSync(snapshot);
  corrupted.exec('UPDATE general_grants SET alias_key=zeroblob(32)');
  corrupted.close();
  assert.throws(() => openStore(snapshot, key), /Invalid secret grant/);
});

test('general grants separate token roles and follow the current value and availability', async t => {
  const { store } = setup(t);
  const admin = randomBytes(32).toString('hex');
  const runtime = randomBytes(32).toString('hex');
  const server = managementServer(store, admin, runtime);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); store.close(); });
  async function call(token, path, method = 'GET', input) {
    const result = await fetch(`http://127.0.0.1:${server.address().port}/v1/${path}`, {
      headers: { authorization: `Bearer ${token}` }, method,
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    assert.equal(result.headers.get('cache-control'), 'no-store');
    return { status: result.status, payload: await result.json() };
  }
  const secret = 'synthetic-checkout-value';
  const rotation = 'synthetic-rotation-value';
  const grant = { alias: 'demo_alias-0', description: 'Approved.' };
  const secretPath = 'internal/secrets/example';
  const grantPath = 'grants/example';
  const getGrantState = async () => (await call(admin, 'grants')).payload;
  const getAvailable = async () => (await call(runtime, 'ops/secrets')).payload;
  const checkout = alias => call(runtime, 'ops/checkout', 'POST', { alias });
  const setGrant = (path, entry) => call(admin, path, 'PUT', entry);
  assert.equal((await call(admin, secretPath, 'PUT', { ...metadata, value: secret })).status, 200);
  assert.equal((await call(admin, 'internal/secrets/other', 'PUT', { ...metadata, value: 'second-secret' })).status, 200);
  assert.equal((await call(runtime, secretPath)).status, 401);
  assert.equal((await call(runtime, 'grants')).status, 401);
  assert.equal((await call(runtime, grantPath, 'PUT', grant)).status, 401);
  assert.equal((await call(admin, 'ops/secrets')).status, 401);
  assert.equal((await call(admin, 'ops/checkout', 'POST', { alias: grant.alias })).status, 401);
  assert.deepEqual(await getAvailable(), { items: [] });
  assert.equal((await checkout(grant.alias)).status, 404);
  assert.deepEqual(await getGrantState(), { items: [], history: [] });
  assert.equal((await setGrant(grantPath, { ...grant, alias: '!' })).status, 400);
  assert.equal((await setGrant(grantPath, { ...grant, description: 'a'.repeat(513) })).status, 400);
  assert.equal((await setGrant('grants/unknown', grant)).status, 404);
  assert.equal((await setGrant(grantPath, grant)).status, 200);
  assert.equal((await setGrant('grants/other', grant)).status, 409);
  assert.deepEqual(await getGrantState(), { items: [{ id: 'example', ...grant }], history: [] });
  assert.deepEqual(await getAvailable(), { items: [{ ...grant, expiresAt: null }] });
  assert.equal((await checkout(null)).status, 400);
  assert.deepEqual(await checkout(grant.alias), { status: 200, payload: { value: secret } });
  const { history } = await getGrantState();
  assert.deepEqual(history.map(({ id, operation }) => ({ id, operation })), [{ id: 'example', operation: 'checkout' }]);
  assert.equal(typeof history[0].at, 'string');

  assert.equal((await call(admin, secretPath, 'PUT', { ...metadata, value: rotation })).status, 200);
  assert.deepEqual(await checkout(grant.alias), { status: 200, payload: { value: rotation } });
  const edited = { alias: 'new-alias', description: 'A new description.' };
  assert.equal((await setGrant(grantPath, edited)).status, 200);
  assert.equal((await checkout(grant.alias)).status, 404);
  assert.equal((await call(admin, secretPath, 'PATCH')).status, 200);
  assert.deepEqual(await getAvailable(), { items: [] });
  assert.equal((await checkout(edited.alias)).status, 404);
  assert.deepEqual((await getGrantState()).items, [{ id: 'example', ...edited }]);
  const expired = { ...metadata, expires_at: '2000-01-01T00:00:00Z', value: rotation };
  assert.equal((await call(admin, secretPath, 'PUT', expired)).status, 200);
  assert.deepEqual(await getAvailable(), { items: [] });
  assert.equal((await checkout(edited.alias)).status, 404);
  assert.equal((await call(admin, secretPath, 'PUT', { ...metadata, value: rotation })).status, 200);
  for (let i = 0; i < 2; i++) assert.equal((await call(admin, grantPath, 'DELETE')).status, 200);
  assert.equal((await checkout(edited.alias)).status, 404);
  assert.equal((await setGrant(grantPath, grant)).status, 200);
  assert.equal((await call(admin, secretPath, 'DELETE')).status, 200);
  assert.equal((await checkout(grant.alias)).status, 404);
  assert.equal((await call(admin, secretPath, 'PUT', { ...metadata, value: rotation })).status, 200);
  assert.equal((await checkout(grant.alias)).status, 404);
  assert.deepEqual(await getAvailable(), { items: [] });
  const end = await getGrantState();
  assert.deepEqual(end.items, []);
  assert.deepEqual(end.history.map(({ id, operation }) => ({ id, operation })), [
    { id: 'example', operation: 'checkout' }, { id: 'example', operation: 'checkout' },
  ]);
  assert.equal((await setGrant('grants/other', grant)).status, 200);
});

test('forge request destinations and payload are fixed by provider and action', async () => {
  const { forge } = await import('./operations.mjs');
  const entry = { identity: 'demo', value: 'synthetic-token' };
  for (const kind of ['github', 'forgejo']) {
    const input = { repo: 'sample/work', action: 'create', title: 'Demo', head: 'topic', base: 'main' };
    const result = await forge(kind, entry, input, async (url, options) => {
      assert.equal(url, (kind === 'github' ? 'https://api.github.com' : 'https://git.irrigate.cc/api/v1') + '/repos/sample/work/pulls');
      assert.equal(options.method,'POST');
      assert.equal(options.redirect,'error');
      assert.equal(JSON.parse(options.body).head,'topic');
      return Response.json({ number: 12 });
    });
    assert.equal(result.result.number,12);
    await assert.rejects(forge(kind,entry,{ ...input, repo: 'other/../work' }));
  }
});

test('only management can fence operations and only the lease holder can resume', async t => {
  const { store } = setup(t);
  const admin = randomBytes(32).toString('hex');
  const runtime = randomBytes(32).toString('hex');
  const server = managementServer(store, admin, runtime);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); store.close(); });
  async function status(path, token, owner) {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/v1/${path}`, {
      method: owner ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'x-deploy-operation': owner ?? '' },
    });
    await r.text();
    return r.status;
  }
  assert.equal(await status('drain', runtime, 'a'),401);
  assert.equal(await status('drain', admin, 'a'),200);
  assert.equal(await status('ops/list', runtime),503);
  assert.equal(await status('ops/secrets', runtime),503);
  assert.equal(await status('ops/checkout', runtime, 'a'),503);
  assert.equal(await status('drain', admin, 'b'),409);
  assert.equal(await status('resume', admin, 'b'),409);
  assert.equal(await status('resume', admin, 'a'),200);
  assert.equal(await status('ops/list', runtime),200);
});

test('CI reads are authenticated, paged, bounded and omit workflow payloads', async () => {
  const { forge } = await import('./operations.mjs');
  const input = { repo: 'owner/private', sha: 'a'.repeat(40), action: 'ci-statuses', page: 2 };
  const entry = { value: 'private-token' };
  for (const kind of ['github','forgejo']) {
    const value = await forge(kind,entry,input,async (url, options) => {
      assert.ok(options.headers.authorization.endsWith(entry.value));
      assert.equal(options.method,'GET');
      assert.ok(url.endsWith('page=2'));
      const rows = [{ id: 3, context: 'test', description: 'private' }];
      return Response.json(kind === 'github' ? {statuses:rows,total_count:1} : rows);
    });
    assert.equal(value.result.rows[0].id,3);
    assert.ok(!JSON.stringify(value).includes('private'));
    await assert.rejects(forge(kind,entry,{...input,page:21}));
    const run = await forge(kind,entry,{...input,action:'ci-run',number:12},async url => {
      assert.ok(url.endsWith('/actions/runs/12'));
      return Response.json({id:12,status:'running',event_payload:'secret'});
    });
    assert.equal(run.result.event_payload,undefined);
    const error = await forge(kind,entry,input,async () => new Response('',{status:429,headers:{'retry-after':'35'}}));
    assert.equal(error.retryAfter,35);
  }
});
