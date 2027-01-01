import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { temporaryChats } from '../src/temporary-chat.mjs';

test('a read does not extend retention; expiry waits for running work and never archives', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'expiry-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  let now = 0,
    active = false,
    closed = 0;
  const runtime = {
    async create(dir) {
      await writeFile(join(dir, 'pi.jsonl'), 'fixture');
      return { file: 'pi.jsonl' };
    },
    send() {},
    snapshot: () => ({ messages: [] }),
    active: () => active,
    close() {
      closed++;
    },
    archive() {
      assert.fail('unexpected archival');
    },
  };
  const key = { id: randomUUID(), owner: 'member', forumId: 'context' };
  const service = () => temporaryChats({ root, runtime, now: () => now });
  const { run, temporary } = service();
  const { chat } = await run({ ...key, action: 'create', text: 'test' });
  assert.deepEqual((await run({ owner: 'other', action: 'list' })).chats, []);
  assert.ok((await run({ ...key, action: 'delete', forumId: 'wrong' })).error);
  now = chat.expires - 1;
  assert.equal((await service().run({ ...key, action: 'read' })).chat.expires, chat.expires);
  now++;
  active = true;
  await service().sweep();
  assert.equal(closed, 0);
  active = false;
  assert.ok((await run({ ...key, action: 'promote' })).error);
  await service().sweep();
  assert.equal(closed, 1);
  assert.deepEqual(await readdir(temporary), []);
});
