import { execFile, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export function target(args, cwd) {
  let { provider, repo } = args;
  if (!provider || !repo) {
    let origin;
    try {
      origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', timeout: 3000 }).trim();
    } catch { /* Require explicit target outside a checkout. */ }
    const match = /^(?:git@([^:]+):|https:\/\/([^/]+)\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin ?? '');
    const host = match?.[1] ?? match?.[2];
    const inferred = host === 'github.com' ? 'github' :
      host === (process.env.CREDENTIALD_FORGEJO_HOST || 'git.irrigate.cc') ? 'forgejo' : null;
    if (!inferred || (provider && provider !== inferred)) throw Error('Specify both provider and repo');
    provider = inferred;
    repo ??= match[3];
  }
  if (!['github','forgejo'].includes(provider) || !/^[\w-][\w.-]{0,99}\/[\w-][\w.-]{0,99}$/.test(repo)
    || !(args.pr || args.sha || args.run) || (args.run && (args.pr || args.sha || args.checks))
    || (args.sha !== undefined && !/^[a-f0-9]{40}$/.test(args.sha))) {
    throw Error('Specify a repository and PR (optional expected SHA), full SHA, or run ID alone');
  }
  return { ...args, provider, repo };
}

// Reuse the trusted runtime client. It prints structured upstream errors even
// with a nonzero exit. Never forward stderr, raw exceptions or provider bodies.
function managed(input, signal) {
  return new Promise(resolve => {
    const child = execFile(process.execPath, ['/app/bin/monika-access.mjs', 'forge'],
      { signal, maxBuffer: 10 * 1024 * 1024 }, (_, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch { resolve({ status: 502 }); }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

class Fault extends Error {
  constructor(message, retry = null) { super(message); this.retry = retry; }
}

async function pages(get, action, sha) {
  const items = new Map();
  for (let page = 1; page <= 20; page++) {
    const { rows, total, more } = await get({ action, sha, page });
    if (!Array.isArray(rows) || (total != null && (!Number.isSafeInteger(total) || total < 0))) break;
    for (const row of rows) {
      if (!Number.isSafeInteger(row.id) || items.has(row.id)) throw new Fault('Unstable CI pagination', 1);
      items.set(row.id, row);
    }
    if (!more && (total == null ? rows.length < 50 : items.size === total)) return [...items.values()];
    if (!rows.length) break;
  }
  throw new Fault('Incomplete CI listing or page limit exceeded');
}

const outcomes = {
  pending: 'waiting', queued: 'waiting', waiting: 'waiting', running: 'waiting',
  in_progress: 'waiting', requested: 'waiting', blocked: 'needs_attention',
  success: 'passed', skipped: 'skipped', neutral: 'neutral', failure: 'failed',
  error: 'failed', timed_out: 'failed', cancelled: 'cancelled', canceled: 'cancelled',
  stale: 'indeterminate', action_required: 'needs_attention', startup_failure: 'failed',
};
function normalize(row, name) {
  if (typeof name !== 'string' || !name) throw new Fault('Missing CI name');
  const state = row.need_approval ? 'action_required' : row.status === 'completed'
    ? row.conclusion : row.status ?? row.state;
  const outcome = Object.hasOwn(outcomes, state) ? outcomes[state] : 'indeterminate';
  const url = typeof row.html_url === 'string' && /^https:\/\/[\w.-]+\/[\w./-]{1,300}$/.test(row.html_url)
    ? row.html_url : undefined;
  return { id: row.id, name, outcome, url };
}

async function snapshot(args, get, sha) {
  if (args.run) {
    const row = await get({ action: 'ci-run', number: args.run });
    if (row.id !== args.run) throw new Fault('Unexpected workflow run');
    return [normalize(row, row.name || row.title || `Run ${args.run}`)];
  }
  const checks = [];
  if (args.provider === 'github') {
    // GitHub's latest filter selects attempts; preserve distinct jobs even
    // when display names collide across workflows or apps.
    for (const row of await pages(get, 'ci-checks', sha)) checks.push(normalize(row, row.name));
  }
  const latest = new Map();
  for (const row of await pages(get, 'ci-statuses', sha)) {
    if (!latest.has(row.context) || latest.get(row.context).id < row.id) latest.set(row.context, row);
  }
  for (const row of latest.values()) checks.push(normalize(row, row.context));
  return checks;
}

function summary(checks, expected) {
  const counts = {};
  for (const { outcome } of checks) counts[outcome] = (counts[outcome] ?? 0) + 1;
  const missing = expected?.filter(name => !checks.some(c => c.name === name)) ?? [];
  const problems = checks.filter(c => !['passed','skipped','neutral'].includes(c.outcome));
  problems.sort((a,b) => Number(a.outcome === 'waiting') - Number(b.outcome === 'waiting'));
  return { counts, missing, problems: problems.slice(0, 10).map(({ name, outcome, url }) =>
    ({ name: name.slice(0, 120), outcome, url })) };
}

export async function monitor(args, signal, progress, {
  request = managed, now = Date.now, pause = ms => sleep(ms, undefined, { signal }),
} = {}) {
  const { repo, provider, pr, run, checks, mode, timeout = 1800 } = args;
  const start = now();
  let sha = args.sha, last, stable, since, errors = 0;
  const elapsed = () => now() - start;
  const result = (outcome, extra) => ({ provider, repo, pr, run, sha, outcome,
    seconds: Math.floor(elapsed()/1000), ...last, ...extra });
  const get = async input => {
    signal.throwIfAborted();
    const response = await request({ kind: provider, repo, ...input }, signal);
    signal.throwIfAborted();
    if (response.ok && response.result) return response.result;
    const { status, retryAfter, limited } = response;
    if (status === 429 || (status === 403 && (limited || retryAfter))) throw new Fault('Rate limited', retryAfter || 60);
    if (status >= 500 || status === 408) throw new Fault('Managed forge unavailable; verify enrollment and broker version', retryAfter || 0);
    throw new Fault(`Forge HTTP ${status}; verify target and enrolled credential permissions`);
  };
  const head = async () => {
    const row = await get({ action: 'pr', number: pr });
    if (row.merged === true || (row.merged_at && row.state === 'closed')) return result('merged');
    if (row.state === 'closed') return result('closed');
    if (row.state !== 'open' || !/^[a-f0-9]{40}$/.test(row.head?.sha)) throw new Fault('Invalid PR snapshot');
    sha ??= row.head.sha;
    if (sha !== row.head.sha) return result('superseded', { current: row.head.sha });
  };
  try {
    while (elapsed() < timeout * 1000) {
      let delay;
      try {
        const changed = pr && await head();
        if (changed) return changed;
        const observed = await snapshot(args, get, sha);
        const rows = checks ? observed.filter(c => checks.includes(c.name)) : observed;
        last = summary(rows, checks);
        const { counts, missing } = last;
        const problem = ['needs_attention','indeterminate','failed','cancelled'].find(k => counts[k]);
        const pending = counts.waiting || missing.length || !rows.length;
        const outcome = problem || (counts.passed ? 'passed' : 'non_failing');
        const key = JSON.stringify(rows.map(c => [c.id,c.name,c.outcome]).sort());
        if (pending || stable !== key) { stable = pending ? undefined : key; since = now(); }
        let done;
        if (counts.needs_attention || counts.indeterminate || (args.failFast && problem)) done = problem;
        else if (pending) {
          if (!observed.length && (mode === 'status' || elapsed() >= 120000)) done = 'no_checks';
          else if (mode === 'status') done = 'waiting';
        } else if (run || checks || mode === 'status' || now() - since >= 20000) done = outcome;
        if (done) return (pr && await head()) || result(done);
        progress?.(result(pending ? 'waiting' : 'settling'));
        errors = 0;
        delay = elapsed() < 60000 ? 5 : elapsed() < 300000 ? 10 : elapsed() < 900000 ? 20 : 30;
        delay *= 0.95 + Math.random() * 0.1;
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        if (error.retry === null || mode === 'status' || ++errors > 5) return result('error', { reason: error.message });
        stable = undefined;
        delay = Math.max(error.retry, 2 ** errors + Math.random());
        progress?.(result('retrying', { reason: error.message }));
      }
      await pause(Math.max(0, Math.min(delay * 1000, timeout * 1000 - elapsed())));
    }
    return result('timeout');
  } catch (error) {
    if (!signal.aborted) throw error;
    return result(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'interrupted');
  }
}
