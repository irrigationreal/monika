import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveFollowUps } from '../src/live-follow-ups.mjs';

const run = { runId: 'review', runKey: 'top:review', asyncDir: '/runs/review', deliveryDisposition: 'follow_up' };
function fixture(overrides = {}) {
  const sent = [];
  const proof = { run_key: run.runKey, blocking: false, execution_state: 'terminal', effects_state: 'none', delivery_state: 'pending' };
  const snapshot = async () => ({ byDir: new Map([[run.asyncDir, proof]]) });
  const coordinator = new LiveFollowUps({ snapshot, admit: async (item, live) => { if (live()) sent.push(item); }, ...overrides });
  return { coordinator, proof, sent };
}

test('only live top-level follow-ups wake once across duplicate completion edges', async t => {
  const { coordinator, sent } = fixture();
  t.after(() => coordinator.cancel());
  coordinator.complete(run); // restored mapping, no live registration
  for (const candidate of [{ ...run, deliveryDisposition: 'silent' }, { ...run, deliveryDisposition: 'awaited' }, { ...run, runKey: 'nested:root:review' }]) {
    coordinator.register(candidate); coordinator.complete(candidate);
  }
  const child = { ...run };
  coordinator.register(child); coordinator.complete(child, true); coordinator.complete(child);
  await coordinator.flush();
  assert.deepEqual(sent, []);
  coordinator.register(run); coordinator.complete(run); coordinator.complete(run);
  await Promise.all([coordinator.flush(), coordinator.flush()]);
  coordinator.complete(run); await coordinator.flush();
  assert.deepEqual(sent, [run]);
});

test('terminal proof and an idle parent are both required', async t => {
  let busy = true; let attempts = 0;
  const { coordinator, proof } = fixture({ admit: async () => { attempts++; return busy ? 'busy' : undefined; } });
  t.after(() => coordinator.cancel());
  coordinator.register(run); coordinator.complete(run);
  proof.blocking = true; await coordinator.flush();
  proof.blocking = false; proof.effects_state = 'unknown'; await coordinator.flush();
  assert.equal(attempts, 0);
  proof.effects_state = 'confirmed'; await coordinator.flush();
  assert.equal(coordinator.pending.size, 1);
  busy = false; await coordinator.flush();
  assert.equal(attempts, 2); assert.equal(coordinator.pending.size, 0);
});

test('cancellation while terminal evidence is being checked fences dispatch', async () => {
  const { coordinator, sent } = fixture();
  coordinator.register(run); coordinator.complete(run);
  const flushing = coordinator.flush(); coordinator.cancel(); await flushing;
  coordinator.complete(run); await coordinator.flush();
  assert.deepEqual(sent, []);
});

test('uncertain admission is never repeated and does not prevent future quiescence', async t => {
  let attempts = 0;
  const { coordinator } = fixture({ warn() {}, admit: async () => { attempts++; throw new Error('ambiguous'); } });
  t.after(() => coordinator.cancel());
  coordinator.register(run); coordinator.complete(run); await coordinator.flush();
  coordinator.complete(run); await coordinator.flush();
  assert.equal(attempts, 1); assert.equal(coordinator.pending.size, 0);
});
