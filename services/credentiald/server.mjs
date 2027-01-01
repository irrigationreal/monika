import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export function managementServer(store, token) {
  if (!token || token.length < 32) throw Error('Missing management authentication');
  const expected = Buffer.from(`Bearer ${token}`);
  return createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, async (req, res) => {
    function send(status, body) {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    }
    if (req.url === '/healthz' && req.method === 'GET') return send(200, { ok: true });
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(401, { error: 'unauthorized' });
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
  });
}
