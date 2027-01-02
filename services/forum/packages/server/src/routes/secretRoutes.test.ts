import sensible from '@fastify/sensible';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrate } from '../db';
import { ForumStore } from '../store';
import { createAccessHelpers } from '../utils/access';
import { hashToken } from '../utils/auth';
import { registerSecretRoutes } from './secretRoutes';

describe('secret routes', () => {
  let db: Database.Database;
  let store: ForumStore;
  const broker = { putSecret: async () => undefined, disableSecret: async () => undefined, deleteSecret: async () => undefined };
  beforeEach(() => { db = new Database(':memory:'); migrate(db); store = new ForumStore(db); });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    db.close();
  });
  async function app() {
    const instance = Fastify({ logger: false });
    await instance.register(sensible);
    registerSecretRoutes({ app: instance, store, access: createAccessHelpers(instance, store), broker });
    await instance.ready();
    return instance;
  }
  it('blocks anonymous and non-admin connection management', async () => {
    const instance = await app();
    const owner = store.createIdentity('Owner');
    store.createAuthSession('member-token', owner.id);
    const url = '/admin/agent-connections';
    expect((await instance.inject({ method: 'GET', url })).statusCode).toBe(401);
    const headers = { authorization: 'Bearer member-token' };
    expect((await instance.inject({ method: 'GET', url, headers })).statusCode).toBe(403);
    expect((await instance.inject({ method: 'DELETE', url: `${url}/github`, headers })).statusCode).toBe(403);
    await instance.close();
  });
  function enableGrantBroker() {
    vi.stubEnv('MONIKA_CREDENTIALD_BASE_URL', 'http://credentiald.test:7730');
    vi.stubEnv('MONIKA_CREDENTIALD_MANAGEMENT_TOKEN', 'fixture-management-token-not-a-credential');
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  function addSecret(ownerIdentityId: string, id: string) {
    store.createSecret({ id, ownerIdentityId, name: id, tags: [], expiresAt: null, enabled: true });
  }

  it('rejects anonymous, member, API key, impersonation and cross-owner grant management before contacting custody', async () => {
    const instance = await app();
    const fetch = enableGrantBroker();
    const admin = store.createIdentity('Admin', 'admin');
    const other = store.createIdentity('Other');
    store.createAuthSession('admin-session', admin.id);
    store.createAuthSession('member-session', other.id);
    store.createApiKey({ identityId: admin.id, label: 'Fixture', scopes: ['admin'], tokenHash: hashToken('admin-key'), tokenPrefix: 'fixture' });
    store.createImpersonationToken({ ownerIdentityId: other.id, impersonatedIdentityId: admin.id, label: 'Fixture', scopes: ['admin'], tokenHash: hashToken('admin-impersonation'), tokenPrefix: 'fixture' });
    addSecret(admin.id, 'own-id');
    addSecret(other.id, 'other-id');
    const base = '/admin/secret-grants';
    const payload = { alias: 'test-alias', description: '' };
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      const url = method === 'GET' ? base : `${base}/own-id`;
      const body = method === 'PUT' ? { payload } : {};
      expect((await instance.inject({ method, url, ...body })).statusCode).toBe(401);
      for (const token of ['member-session', 'admin-key', 'admin-impersonation']) {
        expect((await instance.inject({ method, url, ...body, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
      }
      if (method !== 'GET') {
        for (const id of ['other-id', 'missing']) {
          expect((await instance.inject({ method, url: `${base}/${id}`, ...body, headers: { authorization: 'Bearer admin-session' } })).statusCode).toBe(404);
        }
      }
    }
    expect(fetch).not.toHaveBeenCalled();
    await instance.close();
  });

  it('filters grant list and checkout history by owner, and sends only grant metadata in management writes', async () => {
    const instance = await app();
    const fetch = enableGrantBroker();
    const admin = store.createIdentity('Admin', 'admin');
    const other = store.createIdentity('Other', 'admin');
    store.createAuthSession('admin-session', admin.id);
    addSecret(admin.id, 'own-id');
    addSecret(admin.id, 'private-id');
    addSecret(other.id, 'other-id');
    const headers = { authorization: 'Bearer admin-session' };
    const url = '/admin/secret-grants';
    const own = { id: 'own-id', alias: 'mail', description: 'Audit only' };
    const event = { id: 'own-id', at: '2026-11-01T00:00:00Z', operation: 'checkout' };
    fetch.mockResolvedValueOnce(Response.json({
      items: [{ ...own, value: 'unexpected-canary' }, { ...own, id: 'other-id', alias: 'other' }],
      history: [{ ...event, value: 'unexpected-canary' }, { ...event, id: 'other-id' }, { ...event, id: 'deleted-id' }],
    }));
    const list = await instance.inject({ method: 'GET', url, headers });
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json()).toMatchObject({ available: true, items: [own], history: [event] });
    expect(list.json().secrets.map((item: { id: string }) => item.id).sort()).toEqual(['own-id', 'private-id']);
    expect(list.body).not.toMatch(/unexpected-canary|other-id|deleted-id/);

    const writeUrl = `${url}/own-id`;
    for (const payload of [
      { alias: 'Bad alias', description: '' },
      { alias: 'valid', description: 'x'.repeat(513) },
      { alias: 'valid', description: '', value: 'unused-canary' },
    ]) {
      expect((await instance.inject({ method: 'PUT', url: writeUrl, headers, payload })).statusCode).toBe(400);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    const payload = { alias: 'mail-new', description: 'Updated instructions' };
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await instance.inject({ method: 'PUT', url: writeUrl, headers, payload })).json()).toEqual({ ok: true });
    expect(fetch).toHaveBeenLastCalledWith('http://credentiald.test:7730/v1/grants/own-id', expect.objectContaining({
      method: 'PUT', redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer fixture-management-token-not-a-credential' }),
      body: JSON.stringify(payload),
    }));
    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    expect((await instance.inject({ method: 'DELETE', url: writeUrl, headers })).json()).toEqual({ ok: true });
    expect(fetch).toHaveBeenLastCalledWith('http://credentiald.test:7730/v1/grants/own-id', expect.objectContaining({ method: 'DELETE' }));
    expect(store.getSecret('own-id', admin.id)).toMatchObject({ name: 'own-id', enabled: true });
    await instance.close();
  });

  it('reports legacy mode separately from broker failure and never relays broker errors', async () => {
    const instance = await app();
    const admin = store.createIdentity('Admin', 'admin');
    store.createAuthSession('admin-session', admin.id);
    addSecret(admin.id, 'own-id');
    const headers = { authorization: 'Bearer admin-session' };
    const url = '/admin/secret-grants';
    const fetch = enableGrantBroker();
    vi.stubEnv('MONIKA_CREDENTIALD_BASE_URL', undefined);
    expect((await instance.inject({ method: 'GET', url, headers })).json()).toEqual({ available: false });
    expect((await instance.inject({ method: 'DELETE', url: `${url}/own-id`, headers })).statusCode).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('MONIKA_CREDENTIALD_BASE_URL', 'http://credentiald.test:7730');
    fetch.mockResolvedValueOnce(Response.json({ error: 'internal-canary' }, { status: 502 }));
    const result = await instance.inject({ method: 'GET', url, headers });
    expect(result.statusCode).toBe(503);
    expect(result.body).not.toContain('internal-canary');
    await instance.close();
  });

  it('requires browser sessions, enforces SQL-backed ownership, and never returns plaintext', async () => {
    const instance = await app();
    const owner = store.createIdentity('Owner');
    const other = store.createIdentity('Other');
    store.createAuthSession('owner-token', owner.id);
    store.createAuthSession('other-token', other.id);
    expect((await instance.inject({ method: 'GET', url: '/secrets' })).statusCode).toBe(401);
    const created = await instance.inject({ method: 'POST', url: '/secrets', headers: { authorization: 'Bearer owner-token' }, payload: { name: 'API token', value: 'plaintext-value', tags: ['prod'] } });
    expect(created.statusCode).toBe(200);
    expect(JSON.stringify(created.json())).not.toContain('plaintext-value');
    expect((db.prepare('select * from secrets').get() as { name: string; tags_json: string }).name).toBe('API token');
    expect(JSON.stringify(db.prepare('select * from secrets').get())).not.toContain('plaintext-value');
    const id = created.json().secret.id as string;
    expect((await instance.inject({ method: 'GET', url: '/secrets', headers: { authorization: 'Bearer other-token' } })).json()).toEqual({ items: [] });
    expect((await instance.inject({ method: 'DELETE', url: `/secrets/${id}`, headers: { authorization: 'Bearer other-token' } })).statusCode).toBe(404);
    expect((await instance.inject({ method: 'GET', url: '/secrets', headers: { authorization: 'Bearer owner-token' } })).json().items[0]).not.toHaveProperty('value');
  });
  it('preserves disabled state when replacing a secret without explicit enablement', async () => {
    const instance = await app();
    const owner = store.createIdentity('Owner');
    store.createAuthSession('owner-token', owner.id);
    const created = await instance.inject({ method: 'POST', url: '/secrets', headers: { authorization: 'Bearer owner-token' }, payload: { name: 'API token', value: 'first-value' } });
    const id = created.json().secret.id as string;
    expect((await instance.inject({ method: 'PATCH', url: `/secrets/${id}/disable`, headers: { authorization: 'Bearer owner-token' } })).statusCode).toBe(200);
    const replaced = await instance.inject({ method: 'PUT', url: `/secrets/${id}`, headers: { authorization: 'Bearer owner-token' }, payload: { name: 'API token', value: 'second-value' } });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().secret.enabled).toBe(false);
  });
});
