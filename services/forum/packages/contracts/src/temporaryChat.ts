import { z } from 'zod';

export const ChatContextPolicySchema: z.ZodType<import('@irrigationreal/codex-forum-core').ChatContextPolicy> =
  z.object({
    enabled: z.boolean(),
    fallback: z.boolean(),
    terms: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(100)
          .regex(/[\p{L}\p{N}]/u)
      )
      .max(200)
      .transform((terms) => [...new Set(terms.map((t) => t.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')))]),
  });
const context = z.object({
  id: z.string(),
  name: z.string(),
  visibility: z.string(),
  chatContext: ChatContextPolicySchema,
});
export type ChatContextOption = z.infer<typeof context>;
const chat = z.object({ id: z.uuid(), forumId: z.string().min(1).max(128) });
const message = chat.extend({
  model: z.string().max(256).optional(),
  reasoning: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
  fileId: z.uuid().optional(),
  text: z.string().trim().min(1).max(60000),
});
export const TemporaryChatRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  chat.extend({ action: z.enum(['read', 'stop', 'delete', 'title']) }),
  message.extend({ action: z.enum(['create', 'send', 'steer']) }),
  chat.extend({ action: z.literal('promote'), title: z.string().trim().min(1).max(160) }),
]);
const summary = chat.extend({ preview: z.string(), updated: z.number(), expires: z.number(), active: z.boolean() });
export const TemporaryChatResponseSchema = z.object({
  contexts: z.array(context).optional(),
  chats: z.array(summary).optional(),
  chat: summary.optional(),
  deleted: z.boolean().optional(),
  activity: z
    .enum(['idle', 'responding', 'compacting', 'background', 'stopping', 'uncertain', 'stopped', 'failed'])
    .optional(),
  autoCompact: z.boolean().optional(),
  model: z.string().optional(),
  reasoning: z.string().optional(),
  contextPercent: z.number().optional(),
  traceGroup: z.string().nullable().optional(),
  trace: z
    .array(
      z.object({
        id: z.string(),
        tool: z.string(),
        group: z.string().nullable(),
        startedAt: z.string(),
        finishedAt: z.string().optional(),
        exitCode: z.number().optional(),
      })
    )
    .max(64)
    .optional(),
  failure: z.boolean().optional(),
  messages: z
    .array(
      z.object({
        id: z.string(),
        role: z.enum(['user', 'assistant']),
        file: z.object({ id: z.string(), filename: z.string() }).optional(),
        timestamp: z.string(),
        text: z.string(),
      })
    )
    .optional(),
  title: z.string().optional(),
  tools: z.array(z.string()).optional(),
  memoryEdits: z.number().optional(),
  topicId: z.string().optional(),
  error: z.string().optional(),
});
export type TemporaryChatRequest = z.infer<typeof TemporaryChatRequestSchema>;
export type TemporaryChatResponse = z.infer<typeof TemporaryChatResponseSchema>;
export type TemporaryChatSummary = z.infer<typeof summary>;
