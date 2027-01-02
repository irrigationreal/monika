import sensible from '@fastify/sensible';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { expect, it } from 'vitest';

import { AdminUpdateForumRequestSchema } from '@irrigationreal/codex-forum-contracts';

import { migrate } from '../db';
import { ForumStore } from '../store';
import { createAccessHelpers } from '../utils/access';
import { registerTemporaryChatRoutes } from './temporaryChatRoutes';

import type { EchsClient } from '../echsClient';

it('atomically switches the site default without disclosing private terms or assuming a fallback', async () => {
  const db = new Database(':memory:');
  const app = Fastify();
  try {
    migrate(db);
    const store = new ForumStore(db);
    const member = store.createIdentityWithPassword('Member', 'context-member', 'pw-hash', 'human');
    store.createAuthSession('test-context', member.id);
    const open = store.createForum('Garden');
    const restricted = store.createForum('Restricted', null, null, null, null, 'active', 'admin');
    const policy = AdminUpdateForumRequestSchema.parse({
      chatContext: { terms: [' Rose ', 'ROSE'], enabled: true, fallback: true },
    }).chatContext!;
    expect(policy.terms).toEqual(['rose']);
    store.setChatContext(open.id, policy);
    expect(() =>
      store.runInTransaction(() => {
        store.setChatContext(restricted.id, policy);
        throw new Error('rollback');
      })
    ).toThrow('rollback');
    expect(store.getChatContext(open.id)).toEqual(policy);
    store.setChatContext(restricted.id, { ...policy, terms: ['hidden'] });
    await app.register(sensible);
    registerTemporaryChatRoutes(
      app,
      createAccessHelpers(app, store),
      {
        temporaryChat: async () => ({ chats: [], tools: ['internal'], traceGroup: 'secret', trace: [] }),
      } as unknown as EchsClient,
      null,
      store
    );
    const res = await app.inject({
      method: 'POST',
      url: '/temporary-chat',
      headers: { authorization: 'Bearer test-context' },
      payload: { action: 'list' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().contexts).toContainEqual({
      id: open.id,
      name: open.name,
      visibility: open.visibility,
      chatContext: { ...policy, fallback: false },
    });
    expect(res.body).not.toContain('hidden');
    const read = await app.inject({
      method: 'POST',
      url: '/temporary-chat',
      headers: { authorization: 'Bearer test-context' },
      payload: { action: 'read', id: crypto.randomUUID(), forumId: open.id },
    });
    expect(read.statusCode).toBe(200);
    for (const result of [res, read])
      for (const field of ['trace', 'traceGroup', 'tools']) expect(result.json()).not.toHaveProperty(field);
  } finally {
    await app.close();
    db.close();
  }
});
