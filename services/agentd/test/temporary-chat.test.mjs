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

import { chatPresentation, chatActivity } from '../src/chat-presentation.mjs';

test('background lifecycle guards do not impersonate a reply or override cancellation', () => {
  const conv = { session: {} };
  assert.equal(chatActivity(conv, true), 'background');
  conv.current = {};
  assert.equal(chatActivity(conv, true), 'responding');
  conv.session.isCompacting = true;
  assert.equal(chatActivity(conv, true), 'compacting');
  assert.equal(chatActivity(conv, true, 'stopping'), 'stopping');
  assert.equal(chatActivity(null, false, 'uncertain'), 'uncertain');
  assert.equal(chatActivity(null, false, 'stopped'), 'stopped');
});

test('snapshot recovers model and bounds trace without leaking tool payloads', () => {
  const branch = [
    { type: 'model_change', provider: 'test', modelId: 'fixture' },
    { type: 'thinking_level_change', thinkingLevel: 'medium' },
    { type: 'message', id: 'u', message: { role: 'user' } },
    ...Array.from({ length: 70 }, (_, i) => ({
      type: 'message',
      id: `t${i}`,
      timestamp: new Date().toISOString(),
      message: { role: 'toolResult', toolName: 'read', content: 'private' },
    })),
    {
      type: 'message',
      timestamp: new Date().toISOString(),
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            name: 'bash',
            id: 'live',
            arguments: { command: 'private' },
          },
        ],
      },
    },
  ];
  const result = chatPresentation(branch, { session: { isStreaming: true } }, true);
  assert.equal(result.model, 'test/fixture');
  assert.equal(result.reasoning, 'medium');
  assert.equal(result.trace.length, 64);
  assert.equal(result.trace.at(-1).id, 'live');
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(chatPresentation(branch, null, false).trace.at(-1).id, 't69');
});

test('stopping is visible and reconciliation does not repeat the stop or renew expiry', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'chat-stop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let stopped = 0;
  const runtime = {
    create: async () => ({ file: 'pi.jsonl' }),
    active: () => false,
    send() {},
    stop() {
      stopped++;
      return { state: 'stopping', ok: false };
    },
    snapshot(file, record, result) {
      return {
        activity: result?.state ?? (record.cancellation ? 'stopped' : 'idle'),
      };
    },
  };
  const { run } = temporaryChats({ root, runtime });
  const key = { owner: 'member', forumId: 'f', id: randomUUID() };
  const original = await run({ ...key, action: 'create', text: 'hello' });
  assert.equal((await run({ ...key, action: 'stop' })).activity, 'stopping');
  const read = await run({ ...key, action: 'read' });
  assert.equal(read.activity, 'stopped');
  assert.equal(read.chat.expires, original.chat.expires);
  assert.equal(stopped, 1);
});
