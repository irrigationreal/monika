import test from 'node:test';
import assert from 'node:assert/strict';
import { monitor, target } from '../config/extensions/ci-wait-core.mjs';
import { isDirectOnlyTool } from '../config/extensions/codemode-core.mjs';

const sha = 'a'.repeat(40);
const base = { repo: 'example/private', provider: 'github', sha };
const ok = result => ({ ok: true, result });
const list = (rows, total = rows.length) => ok({ rows, total });
const job = (id, conclusion = 'success') => ({ id, name: 'build', status: 'completed', conclusion });
function simulate(options, respond, stop) {
  let time = 0;
  const controller = new AbortController();
  return monitor({ ...base, ...options }, controller.signal, undefined, {
    now: () => time,
    pause: async ms => { time += ms; if (stop) controller.abort(); },
    request: async input => respond(input, time, controller) ?? list([]),
  });
}

test('direct only and mutually exclusive targets', () => {
  assert.ok(isDirectOnlyTool('ci_wait'));
  assert.throws(() => target({ ...base, run: 1 }));
  assert.throws(() => target({ ...base, sha: 'bad' }));
  assert.deepEqual(target(base), base);
});
test('discovery, late failures and settlement', async () => {
  const r = await simulate({}, ({action}, t) => action === 'ci-checks' && t > 5000
    ? list(t > 15000 ? [job(1),job(2,'failure')] : [job(1)]) : list([]));
  assert.equal(r.outcome, 'failed');
  assert.ok(r.seconds >= 35);
  assert.equal(r.counts.passed, 1);
});
test('no implicit success on absent checks, missing gates or interrupted waits', async () => {
  assert.equal((await simulate({}, () => list([]))).outcome, 'no_checks');
  const r = await simulate({ timeout: 5, checks: ['build','test'] }, ({action}) => action === 'ci-checks' ? list([job(1)]) : list([]));
  assert.equal(r.outcome, 'timeout');
  assert.deepEqual(r.missing, ['test']);
  assert.equal((await simulate({}, () => list([]), true)).outcome, 'interrupted');
  assert.equal((await simulate({}, (_,t,c) => { c.abort(); })).outcome, 'interrupted');
});
test('paginate, preserve same-name jobs and use latest status per context', async () => {
  const r = await simulate({ mode: 'status' }, ({action,page}) => action === 'ci-checks'
    ? list([job(page, page === 1 ? 'success' : 'skipped')], 2)
    : list([{id: 3, context:'test', state:'success'}, {id: 1, context:'test', state:'failure'}]));
  assert.deepEqual(r.counts, { passed: 2, skipped: 1 });
  assert.equal((await simulate({mode:'status'}, () => list([job(1)], 2))).outcome, 'error');
});
test('Forgejo and single runs', async () => {
  const r = await simulate({ provider: 'forgejo' }, ({ action }) => {
    assert.equal(action, 'ci-statuses');
    return list([{id: 1, context: 'test', status: 'failure'}]);
  });
  assert.equal(r.outcome, 'failed');
  for (const [status, expected] of [['cancelled','cancelled'],['success','passed'],['unknown','indeterminate'],['skipped','non_failing']]) {
    assert.equal((await simulate({sha:undefined,run:2}, () => ok({id:2,status}))).outcome, expected);
  }
});
test('PR rechecked before returning a terminal result', async () => {
  let n = 0;
  const r = await simulate({ pr: 3, checks: ['build'] }, ({ action }) => action === 'pr'
    ? ok({ state:'open', head:{sha: n++ ? 'b'.repeat(40) : sha} }) : action === 'ci-checks' ? list([job(1)]) : list([]));
  assert.equal(r.outcome, 'superseded');
});
test('rate limits, transient errors, permanent denial and early failure', async () => {
  let n = 0;
  const r = await simulate({failFast:true}, ({action}) => action === 'ci-statuses' ? list([]) : [ {status:429,retryAfter:45}, {status:503} ][n++] ?? list([job(1,'failure'),{id:2,name:'test',status:'queued'}]));
  assert.equal(r.outcome,'failed');
  assert.ok(r.seconds >= 49);
  const denied = await simulate({}, () => ({status:404}));
  assert.equal(denied.outcome,'error');
  assert.equal(denied.seconds,0);
});

test('named gates can register after long upstream builds', async () => {
  const result = await simulate({ checks: ['gate'] }, ({action}, time) => {
    if (action === 'ci-statuses') return list([]);
    return time < 180000 ? list([{id:1, name:'build', status:'in_progress'}])
      : list([job(1), {...job(2), name:'gate'}]);
  });
  assert.equal(result.outcome, 'passed');
  assert.ok(result.seconds >= 180);
});
