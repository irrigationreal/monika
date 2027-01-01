import { pipeline } from 'node:stream/promises';
import { request } from 'node:https';
import { destination, repository } from './operations.mjs';

// Git smart HTTP only. Derive upstream from operator configuration; do not
// forward caller headers, upstream cookies, redirects, or upstream errors.
export async function gitTransport(req, res, entry, kind, repo, path) {
  const service = path.match(/^(?:info\/refs\?service=)?(git-(?:upload|receive)-pack)$/)?.[1];
  const discovery = path.startsWith('info/');
  if (!service || req.method !== (discovery ? 'GET' : 'POST')) throw Error('Invalid transport');
  const target = `https://${destination(kind).host}/${repository(repo)}.git/${path}`;
  const headers = { authorization: `Basic ${Buffer.from(`${entry.identity}:${entry.value}`).toString('base64')}`, 'user-agent': 'git/monika' };
  if (!discovery) headers['content-type'] = `application/x-${service}-request`;
  const upstream = request(target, { method: req.method, headers, signal: AbortSignal.timeout(180000) });
  const response = new Promise((resolve, reject) => {
    upstream.once('response', resolve);
    upstream.once('error', reject);
  });
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
  const result = await response;
  const type = `application/x-${service}-${discovery ? 'advertisement' : 'result'}`;
  if (result.statusCode !== 200 || result.headers['content-type'] !== type) {
    result.destroy();
    throw Error('Git transport failed');
  }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  await pipeline(result, res);
}
