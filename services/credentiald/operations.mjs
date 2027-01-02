import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

function check(ok) { if (!ok) throw Error('Invalid operation'); }
export const kinds = ['github', 'forgejo', 'openpgp', 'ssh-ca'];
export function validateConnection(kind, entry) {
  check(typeof entry.identity === 'string' && kinds.includes(kind) && typeof entry.value === 'string' && entry.value.length > 0 && entry.value.length <= 131072);
  if (kind === 'openpgp') {
    check(/^[a-fA-F0-9]{40}$/.test(entry.identity) && entry.value.startsWith('-----BEGIN PGP PRIVATE KEY BLOCK-----'));
  } else if (kind === 'ssh-ca') {
    check(/^[a-z][a-z0-9_-]{0,63}$/.test(entry.identity) && entry.value.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----'));
  } else {
    check(/^[a-zA-Z0-9_-]{1,64}$/.test(entry.identity) && /^[!-~]+$/.test(entry.value));
  }
}

export function repository(repo) {
  check(typeof repo === 'string' && /^[\w-][\w.-]{0,99}\/[\w-][\w.-]{0,99}$/.test(repo));
  return repo;
}

export function destination(kind) {
  if (kind === 'github') return { host: 'github.com', api: 'https://api.github.com' };
  check(kind === 'forgejo');
  const host = process.env.CREDENTIALD_FORGEJO_HOST || 'git.irrigate.cc';
  check(/^[a-z0-9][a-z0-9.-]+$/.test(host));
  return { host, api: `https://${host}/api/v1` };
}

export async function forge(kind, entry, input, request = fetch) {
  const base = `${destination(kind).api}/repos/${repository(input.repo)}`;
  const { number, action, title, body, head, base: target, sha } = input;
  let path = '', data;
  if (['pr', 'comment', 'merge', 'edit'].includes(action)) check(Number.isSafeInteger(number) && number > 0);
  const page = input.page ?? 1;
  const github = kind === 'github';
  const ci = typeof action === 'string' && action.startsWith('ci-');
  if (ci) check(Number.isSafeInteger(page) && page > 0 && page <= 20);
  switch (action) {
    case 'ci-run':
      check(Number.isSafeInteger(number) && number > 0);
      path = '/actions/runs/' + number;
      break;
    case 'ci-checks':
    case 'ci-statuses':
      check(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
      if (action === 'ci-checks') check(github);
      path = '/commits/' + sha + (github
        ? (action === 'ci-checks' ? '/check-runs?filter=latest&' : '/status?') + 'per_page=50&'
        : '/statuses?sort=highestindex&limit=50&') + 'page=' + page;
      break;
    case 'repo': break;
    case 'prs': path = '/pulls'; break;
    case 'issues': path = '/issues'; break;
    case 'pr': path = `/pulls/${number}`; break;
    case 'checks':
      check(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
      path = `/commits/${sha}/${kind === 'github' ? 'check-runs' : 'status'}`;
      break;
    case 'create':
      check([title, head, target].every(x => typeof x === 'string' && x));
      path = '/pulls'; data = { title, head, base: target, body }; break;
    case 'edit': path = `/pulls/${number}`; data = { title, body }; break;
    case 'comment': path = `/issues/${number}/comments`; data = { body }; break;
    case 'merge':
      check(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
      path = `/pulls/${number}/merge`;
      data = kind === 'github' ? { sha, merge_method: 'squash' } : { head_commit_id: sha, Do: 'squash' }; break;
    default: throw Error('Unknown forge action');
  }
  const method = action === 'edit' ? 'PATCH' : action === 'merge' && kind === 'github' ? 'PUT' : data ? 'POST' : 'GET';
  const response = await request(base + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { authorization: `${kind === 'github' ? 'Bearer' : 'token'} ${entry.value}`, 'user-agent': 'monika-credentiald', 'content-type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  if (!response.ok && (ci || action === 'pr')) {
    const retry = response.headers.get('retry-after');
    const reset = response.headers.get('x-ratelimit-reset');
    const limited = response.headers.get('x-ratelimit-remaining') === '0';
    const seconds = retry == null ? 0 : /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry) - Date.now()) / 1000;
    const delay = Math.max(0, seconds || 0, limited ? Number(reset) - Date.now()/1000 || 0 : 0);
    return { status: response.status, ok: false, retryAfter: Math.min(86400, Math.ceil(delay)), limited };
  }
  if (!response.ok || response.status === 204) return { status: response.status, ok: response.ok };
  let text = '';
  for await (const chunk of response.body) {
    text += Buffer.from(chunk).toString('latin1');
    check(text.length <= 8 * 1024 * 1024);
  }
  const result = JSON.parse(Buffer.from(text, 'latin1').toString());
  check(!JSON.stringify(result).includes(entry.value));
  if (ci) {
    // Workflow payloads and check output can include large, private event bodies.
    const project = ({ id, name, title, context, status, state, conclusion, html_url, need_approval }) =>
      ({ id, name, title, context, status, state, conclusion, html_url, need_approval });
    if (action === 'ci-run') return { status: response.status, ok: true, result: project(result) };
    const rows = github ? (action === 'ci-checks' ? result.check_runs : result.statuses) : result;
    check(Array.isArray(rows));
    const total = github ? result.total_count : response.headers.get('x-total-count');
    if (github) check(Number.isSafeInteger(total) && total >= 0);
    const more = /rel="next"/.test(response.headers.get('link') ?? '');
    return { status: response.status, ok: true, result: {
      rows: rows.map(project), total: total == null ? null : Number(total), more,
    } };
  }
  return { status: response.status, ok: true, result };
}

// No arbitrary data signing. Accept only the canonical Git commit layout
// generated by the configured identity; never execute repository programs.
export function signCommit(entry, input) {
  const raw = Buffer.from(input.commit, 'base64');
  const split = raw.indexOf('\n\n');
  check(split > 0 && raw.length <= 262144 && !raw.includes(0));
  const lines = raw.subarray(0, split).toString().split('\n');
  check(/^tree [a-f0-9]{40}$/.test(lines.shift()));
  while (/^parent [a-f0-9]{40}$/.test(lines[0])) lines.shift();
  const identity = `${process.env.CREDENTIALD_GIT_NAME || 'Monika'} <${process.env.CREDENTIALD_GIT_EMAIL || 'monika@neosynth.net'}>`;
  check(lines.length === 2 && ['author', 'committer'].every((field, i) => {
    const prefix = `${field} ${identity} `;
    return lines[i].startsWith(prefix) && /^\d+ [+-]\d{4}$/.test(lines[i].slice(prefix.length));
  }));
  const dir = mkdtempSync('/tmp/sign-');
  const run = (args, data) => execFileSync('gpg', ['--homedir', dir, '--batch', '--no-tty', '--pinentry-mode', 'error', ...args],
    { input: data, timeout: 10000, stdio: ['pipe','pipe','ignore'] });
  try {
    run(['--import'], entry.value);
    const status = run(['--status-fd', '1', '--output', `${dir}/signature`, '--local-user', `${entry.identity}!`, '--armor', '--detach-sign'], raw);
    const signature = readFileSync(`${dir}/signature`);
    const created = status.toString().split('\n').find(line => line.startsWith('[GNUPG:] SIG_CREATED '));
    check(created && created.endsWith(entry.identity.toUpperCase()));
    run(['--verify', `${dir}/signature`, '-'], raw);
    return { signature: signature.toString(), fingerprint: entry.identity, created };
  } finally {
    try { execFileSync('gpgconf', ['--homedir', dir, '--kill', 'all'], { timeout: 3000, stdio: 'ignore' }); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

export function certify(entry, input) {
  check(typeof input.publicKey === 'string' && /^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(input.publicKey));
  const dir = mkdtempSync('/tmp/cert-');
  try {
    writeFileSync(`${dir}/ca`, entry.value.trim() + '\n', { mode: 0o600 });
    writeFileSync(`${dir}/id.pub`, input.publicKey + '\n');
    execFileSync('ssh-keygen', ['-q', '-s', `${dir}/ca`, '-I', randomUUID(), '-V', '-30s:+5m', '-n', entry.identity,
      '-O', 'clear', '-O', 'permit-pty', `${dir}/id.pub`], { timeout: 5000, stdio: 'ignore' });
    return { certificate: readFileSync(`${dir}/id-cert.pub`, 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
