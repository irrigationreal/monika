import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { AWAITED_GUARD_FAILURE_ENTRY, installAwaitedGuard } from '../src/awaited-guard.mjs';

const SESSION = '/data/sessions/parent.jsonl';

function fixture() {
  const lifecycle = new EventEmitter();
  const hooks = new EventEmitter();
  const on = (bus) => (event, handler) => {
    bus.on(event, handler);
    return () => bus.off(event, handler);
  };
  const ctx = {
    sessionManager: { getSessionFile: () => SESSION, getSessionId: () => 'parent' },
    signal: new AbortController().signal,
  };
  const dispose = installAwaitedGuard({ on: on(hooks), events: { on: on(lifecycle) } });
  const hook = (event, data = {}, context = ctx) => hooks.listeners(event).reduce((result, handler) => handler(data, context) ?? result, undefined);
  const start = () => hook('agent_start');
  function launch(id, overrides = {}) {
    const { toolResult = true, ...eventOverrides } = overrides;
    const asyncDir = `/data/pi-subagents/async-subagent-runs/${id}`;
    const data = { id, sessionId: SESSION, asyncDir, deliveryDisposition: 'awaited', ...eventOverrides };
    lifecycle.emit('subagent:async-started', data);
    if (toolResult) hook('tool_result', { toolName: 'subagent', details: { asyncId: id, asyncDir: data.asyncDir } });
    return data;
  }
  const claim = (runId, overrides = {}) => lifecycle.emit('subagent:result-claimed', {
    runId, runKey: `top:${runId}`, sessionId: SESSION, kind: 'pi-subagents.result-claim',
    deliveryDisposition: 'awaited', claimEntryId: 'claim-entry', ...overrides,
  });
  const stop = (overrides = {}, context = ctx) => hook('turn_end', {
    message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Waiting for the review.' }] },
    outcome: 'completed', entries: [], continue: false, context: { pendingMessages: [] }, toolResults: [], ...overrides,
  }, context);
  return { ctx, hook, start, launch, claim, stop, lifecycle, dispose };
}

test('normal stop with awaited launches continues at the persisted boundary, preserving earlier drafts', () => {
  const guard = fixture();
  guard.start();
  guard.launch('review');
  guard.launch('workflow');
  const existing = { type: 'custom', customType: 'prior', data: {} };
  const result = guard.stop({ entries: [existing] });
  assert.equal(result.continue, true);
  assert.deepEqual(result.entries.slice(0, 1), [existing]);
  const [reminder] = result.entries.slice(1);
  assert.equal(reminder.customType, 'monika.awaited-guard');
  assert.equal(reminder.type, 'custom_message');
  assert.equal(reminder.display, false);
  assert.match(reminder.content, /bg_wait/);
  assert.deepEqual(reminder.details.runIds, ['review', 'workflow']);
});

test('only a claim for the exact root in this session clears the obligation', () => {
  const guard = fixture();
  guard.start();
  guard.launch('review');
  guard.lifecycle.emit('subagent:async-complete', { runId: 'review', success: true });
  guard.claim('review', { sessionId: '/foreign.jsonl' });
  guard.claim('review', { runKey: 'nested:root:review' });
  assert.equal(guard.stop().continue, true);
  guard.claim('review');
  assert.equal(guard.stop(), undefined);
});

test('ignores earlier launches, other sessions, nested/workflow children, and non-awaited or unconfirmed launches', () => {
  const guard = fixture();
  guard.launch('previous');
  guard.start();
  guard.launch('unreported', { toolResult: false });
  guard.launch('foreign', { sessionId: 'foreign' });
  guard.launch('detached', { deliveryDisposition: 'follow_up' });
  guard.launch('silent', { deliveryDisposition: 'silent' });
  guard.launch('child', { parentWorkflowRunId: 'workflow' });
  guard.launch('nested', { asyncDir: '/data/pi-subagents/nested-subagent-runs/root/nested' });
  assert.equal(guard.stop(), undefined);
  guard.launch('new');
  guard.hook('agent_settled');
  guard.start();
  assert.equal(guard.stop(), undefined);
});

test('keeps retry budget across launches and records exhaustion without asking for another turn', () => {
  const guard = fixture();
  guard.start();
  guard.launch('first');
  assert.equal(guard.stop().continue, true);
  guard.claim('first');
  guard.launch('second');
  assert.equal(guard.stop().continue, true);
  const exhausted = guard.stop();
  assert.equal(exhausted.continue, undefined);
  assert.equal(exhausted.entries.length, 1);
  assert.equal(exhausted.entries[0].customType, AWAITED_GUARD_FAILURE_ENTRY);
  assert.deepEqual(exhausted.entries[0].data.runIds, ['second']);
  assert.match(exhausted.entries[0].data.error, /without collecting/);
});

test('does not compete with queued input, another continuation, tool use, or abort/error/length handling', () => {
  const guard = fixture();
  guard.start();
  guard.launch('review');
  assert.equal(guard.stop({ context: { pendingMessages: [{ role: 'user' }] } }), undefined);
  assert.equal(guard.stop({ continue: true }), undefined);
  assert.equal(guard.stop({ toolResults: [{}] }), undefined);
  for (const stopReason of ['aborted', 'error', 'length', 'toolUse']) {
    assert.equal(guard.stop({ message: { role: 'assistant', stopReason, content: [] } }), undefined);
  }
  const controller = new AbortController();
  controller.abort();
  assert.equal(guard.stop({}, { ...guard.ctx, signal: controller.signal }), undefined);
  guard.hook('message_start', { message: { role: 'user' } });
  assert.equal(guard.stop(), undefined);
  guard.launch('new-task');
  assert.equal(guard.stop().continue, true);
});

test('honors a pending supervisor request or a structured bg_wait yield', () => {
  const guard = fixture();
  guard.start();
  guard.launch('review');
  guard.hook('message_start', { message: { role: 'custom', customType: 'subagent_supervisor_request', details: { expectsReply: true, requestId: 'approval' } } });
  assert.equal(guard.stop(), undefined);
  guard.hook('tool_result', { toolName: 'subagent_supervisor', details: { replyTo: 'approval' } });
  assert.equal(guard.stop().continue, true);
  for (const reason of ['supervisor_request', 'user_input']) {
    guard.hook('tool_result', { toolName: 'bg_wait', details: { wait: { reason } } });
    assert.equal(guard.stop(), undefined);
  }
});

test('successful exact stop removes only the selected whole run, and disposal removes all hooks', () => {
  const guard = fixture();
  guard.start();
  guard.launch('review');
  guard.launch('workflow');
  guard.hook('tool_result', { toolName: 'subagent', input: { action: 'stop', id: 'review' } });
  guard.hook('tool_result', { toolName: 'subagent', input: { action: 'stop', id: 'workflow', childId: 'child' } });
  assert.deepEqual(guard.stop().entries[0].details.runIds, ['workflow']);
  guard.dispose();
  assert.equal(guard.lifecycle.listenerCount('subagent:async-started'), 0);
  assert.equal(guard.lifecycle.listenerCount('subagent:result-claimed'), 0);
  assert.equal(guard.stop(), undefined);
});
