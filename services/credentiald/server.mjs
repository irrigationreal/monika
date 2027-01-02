import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

import { certify, forge, signCommit } from './operations.mjs';
import { validAlias, validGrant } from './store.mjs';
import { gitTransport } from './transport.mjs';

async function body(req, limit = 1024 * 1024) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Error('Body limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function managementServer(store, token, operations) {
  if (!token || token.length < 32) throw Error('Missing management authentication');
  if (operations !== undefined && (operations.length < 32 || token === operations)) throw Error('Invalid operations token');
  let active = 0;
  let lease;
  return createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, async (req, res) => {
    function send(status, body) {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    }
    if (req.url === '/healthz' && req.method === 'GET') return send(200, { ok: true });
    const operational = req.url.startsWith('/v1/ops/');
    if (operational && !operations) return send(503, { error: 'operations_unconfigured' });
    const expected = Buffer.from(`Bearer ${operational ? operations : token}`);
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(401, { error: 'unauthorized' });
    if (lease && lease.until <= Date.now()) lease = null;
    if (req.method === 'POST' && ['/v1/drain', '/v1/resume'].includes(req.url)) {
      const owner = req.headers['x-deploy-operation'];
      if (!owner || (lease && owner !== lease.owner)) return send(409, { ok: false });
      if (req.url === '/v1/resume') lease = null;
      else if (active) return send(409, { ok: false });
      else lease = { owner, until: Date.now() + 1800000 };
      return send(200, { ok: true });
    }
    if (lease) return send(503, { error: 'draining' });
    active++;
    try {
      const grantId = /^\/v1\/grants\/([a-zA-Z0-9_-]{1,128})$/.exec(req.url)?.[1];
      try {
        if (req.url === '/v1/grants' && req.method === 'GET') {
          return send(200, { items: store.grants(), history: store.checkoutHistory() });
        }
        if (grantId && req.method === 'PUT') {
          const input = await body(req, 8192).catch(() => null);
          if (!validGrant(input)) return send(400, { error: 'invalid_grant' });
          const result = store.grant(grantId, input);
          if (result === 'not_found') return send(404, { error: result });
          if (result === 'alias_in_use') return send(409, { error: result });
          return send(200, { ok: true });
        }
        if (grantId && req.method === 'DELETE') {
          store.revokeGrant(grantId);
          return send(200, { ok: true });
        }
        if (req.url === '/v1/ops/secrets' && req.method === 'GET') {
          return send(200, { items: store.availableGrants() });
        }
        if (req.url === '/v1/ops/checkout' && req.method === 'POST') {
          const input = await body(req, 8192).catch(() => null);
          if (!validAlias(input?.alias)) return send(400, { error: 'invalid_alias' });
          const result = store.checkout(input.alias);
          return result ? send(200, result) : send(404, { error: 'not_found' });
        }
      } catch {
        return send(503, { error: 'storage_failed' });
      }
      try {
        if (req.url === '/v1/connections' && req.method === 'GET') return send(200, { items: store.connections(), history: store.history() });
        const connection = /^\/v1\/connections\/([a-z-]+)$/.exec(req.url)?.[1];
        if (connection && ['PUT', 'DELETE'].includes(req.method)) {
          const input = req.method === 'PUT' ? await body(req) : null;
          if (req.method === 'PUT' && !input) return send(400, { error: 'invalid_connection' });
          store.configure(connection, input);
          return send(200, { ok: true });
        }
        if (req.url === '/v1/ops/list' && req.method === 'GET') return send(200, { items: store.connections() });
        const git = /^\/v1\/ops\/git\/(github|forgejo)\/([^/]+\/[^/]+)\.git\/(.+)$/.exec(req.url);
        if (git) return await gitTransport(req, res, store.use(git[1], 'git'), git[1], git[2], git[3]);
        if (operational && req.method === 'POST') {
          const input = await body(req);
          switch (req.url) {
            case '/v1/ops/forge': return send(200, await forge(input.kind, store.use(input.kind, 'forge'), input));
            case '/v1/ops/sign': return send(200, signCommit(store.use('openpgp', 'sign'), input));
            case '/v1/ops/certificate': return send(200, certify(store.use('ssh-ca', 'certificate'), input));
          }
        }
      } catch {
        if (res.headersSent) return res.destroy();
        return send(502, { error: 'operation_failed' });
      }
      const id = /^\/v1\/internal\/secrets\/([a-zA-Z0-9_-]{1,128})$/.exec(req.url)?.[1];
      if (!id) return send(404, { error: 'not_found' });
      try {
        switch (req.method) {
          case 'GET': return send(200, store.metadata(id) ?? { id, found: false });
          case 'DELETE': return send(200, { ok: store.delete(id) });
          case 'PATCH': return send(200, { ok: store.disable(id) });
          case 'PUT': {
            let length = 0;
            const chunks = [];
            for await (const chunk of req) {
              length += chunk.length;
              if (length > 1024 * 1024) return send(413, { error: 'too_large' });
              chunks.push(chunk);
            }
            store.put(id, JSON.parse(Buffer.concat(chunks).toString()));
            return send(200, { ok: true });
          }
          default: return send(405, { error: 'unsupported' });
        }
      } catch {
        return send(503, { error: 'storage_failed' });
      }
    } finally { active--; }
  });
}
