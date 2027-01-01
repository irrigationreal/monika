import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMemoryInstructions } from '../../config/extensions/stateful-memory/memory-prompt.js';
import { isTemporaryChat, runContext } from '../../config/extensions/stateful-memory/session-utils.js';

test('run context separates user-only enrichment from custom continuation topic routing', () => {
  assert.deepEqual(runContext({ messageType: 'user', prompt: 'new task' }), {
    userPrompt: 'new task', query: 'new task',
  });
  for (const content of ['delegate result', [{ type: 'text', text: 'delegate result' }, { type: 'image', data: 'not text' }]]) {
    assert.deepEqual(runContext({ messageType: 'custom', message: { content }, prompt: 'not a user prompt' }), {
      userPrompt: '', query: 'delegate result',
    });
  }
  assert.deepEqual(runContext({ messageType: 'custom', message: { content: [] } }), { userPrompt: '', query: '' });
});

test('temporary chats keep observation discipline but skip transcript saves until adopted', () => {
  assert.equal(isTemporaryChat('/agent/sessions/.temporary-chats/chat/pi.jsonl'), true);
  assert.equal(isTemporaryChat('/agent/sessions/adopted-chats/chat/pi.jsonl'), false);
  assert.equal(isTemporaryChat('/agent/sessions/regular/pi.jsonl'), false);
  const instructions = buildMemoryInstructions({ temporary: true });
  assert.match(instructions, /correct_observation/);
  assert.match(instructions, /not archived/);
  assert.doesNotMatch(instructions, /saved automatically/);
  assert.match(buildMemoryInstructions(), /saved automatically/);
});
