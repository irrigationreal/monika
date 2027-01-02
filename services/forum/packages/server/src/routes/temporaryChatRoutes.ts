import { TemporaryChatRequestSchema, TemporaryChatResponseSchema } from '@irrigationreal/codex-forum-contracts';

import { mapChatContextOption } from '../mappers/dto';
import { parseBody } from '../utils/validation';

import type { FastifyInstance } from 'fastify';

import type { EchsClient } from '../echsClient';
import type { PiSessionSyncService } from '../services/piSessionSyncService';
import type { ForumStore } from '../store';
import type { AccessHelpers } from '../utils/access';

export function registerTemporaryChatRoutes(
  app: FastifyInstance,
  access: AccessHelpers,
  client: EchsClient,
  sync: PiSessionSyncService | null,
  store: ForumStore
): void {
  app.post('/temporary-chat', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const user = access.requireScope(access.getCurrentUser(request), 'write');
    if (user.authType !== 'session') throw app.httpErrors.forbidden('Browser session required');
    const identity = access.getIdentityFromRequest(request);
    const input = parseBody(app, TemporaryChatRequestSchema, request.body);
    const owner = user.identityId;
    if (input.action === 'list') {
      const result = TemporaryChatResponseSchema.parse(await client.temporaryChat({ action: 'list', owner }));
      if (identity?.kind !== 'admin') {
        delete result.tools;
        delete result.trace;
        delete result.traceGroup;
      }
      if (result.chats)
        result.chats = result.chats.filter((chat) => {
          const forum = store.getForum(chat.forumId);
          return forum && access.canViewForum(forum, identity);
        });
      result.contexts = store
        .listForums({ includeArchived: false })
        .filter((f) => f.status === 'active' && access.canViewForum(f, identity) && access.canCreateTopic(f, identity))
        .map((f) => mapChatContextOption(f, store.getChatContext(f.id)));
      return result;
    }
    const forum = access.requireForumVisibleById(input.forumId, identity);
    if (
      !['stop', 'delete', 'read'].includes(input.action) &&
      (forum.status !== 'active' || !access.canCreateTopic(forum, identity))
    )
      throw app.httpErrors.forbidden('Context unavailable');
    if (input.action === 'promote' && !sync) throw app.httpErrors.conflict('Pi synchronization is disabled');
    const attachments = [];
    if ('fileId' in input && input.fileId) {
      const file = store.getUserFile(input.fileId);
      const blob = store.getUserFileBlob(input.fileId);
      if (
        !file ||
        file.identity_id !== owner ||
        !file.standalone ||
        blob?.state !== 'ready' ||
        (file.expires_at && Date.parse(file.expires_at) <= Date.now())
      )
        throw app.httpErrors.notFound('Upload unavailable');
      attachments.push({
        id: file.id,
        filename: file.filename,
        mimeType: file.mime_type,
        sizeBytes: file.size_bytes,
        storagePath: blob.storage_path,
        sha256: blob.sha256,
      });
    }
    const result = await client.temporaryChat({
      ...input,
      attachments,
      owner,
      cwd: forum.cwd,
      instructions: forum.pre_prompt,
    });
    if (identity?.kind !== 'admin') {
      delete result.tools;
      delete result.trace;
      delete result.traceGroup;
    }
    if (result.sessionId && input.action === 'promote' && sync) {
      const synced = await sync.refreshSession(result.sessionId);
      const link = store.getPiSessionLinkByPiSessionId(result.sessionId);
      if (!synced.ok || !synced.sessionsChecked || !link)
        throw app.httpErrors.conflict('Promotion pending. Retry to finish projection.');
      access.requireTopicVisible(link.topic_id, request);
      return TemporaryChatResponseSchema.parse({ topicId: link.topic_id });
    }
    return TemporaryChatResponseSchema.parse(result);
  });
}
