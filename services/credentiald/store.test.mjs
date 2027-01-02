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
