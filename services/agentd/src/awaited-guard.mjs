import path from 'node:path';

export const AWAITED_GUARD_FAILURE_ENTRY = 'monika.awaited-guard-exhausted';
const REMINDER = 'monika.awaited-guard';
const MAX_REMINDERS = 2;

// This is an in-run guard, not recovery or result delivery. Only current-run
// launches that the model saw succeed can hold an ordinary model stop open.
// bg_wait still owns waiting and publishing the exact durable result claim.
export function installAwaitedGuard(pi) {
  let current = null;
  const unsubscribes = [
    pi.on('agent_start', (_event, ctx) => {
      const sessionId = ctx.sessionManager.getSessionFile() ?? ctx.sessionManager.getSessionId();
      current = sessionId ? { sessionId, started: new Map(), pending: new Set(), supervisor: new Set(), yielded: false, reminders: 0 } : null;
    }),
    pi.on('agent_settled', () => { current = null; }),
    pi.events.on('subagent:async-started', (data) => {
      if (!current || data?.sessionId !== current.sessionId || data.deliveryDisposition !== 'awaited' || data.parentWorkflowRunId) return;
      const { id, asyncDir } = data;
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)
        || typeof asyncDir !== 'string' || !path.isAbsolute(asyncDir) || path.basename(asyncDir) !== id
        || path.basename(path.dirname(asyncDir)) !== 'async-subagent-runs') return;
      current.started.set(id, asyncDir);
    }),
    pi.events.on('subagent:result-claimed', (claim) => {
      if (!current || claim?.sessionId !== current.sessionId || claim.kind !== 'pi-subagents.result-claim'
        || claim.deliveryDisposition !== 'awaited' || claim.runKey !== `top:${claim.runId}` || !claim.claimEntryId) return;
      current.started.delete(claim.runId);
      current.pending.delete(claim.runId);
    }),
    pi.on('message_start', ({ message }) => {
      if (!current) return;
      if (message.role === 'user') {
        // New user input may replace the previous task, even within the same Pi run.
        current.started.clear();
        current.pending.clear();
        current.supervisor.clear();
        current.yielded = false;
      } else if (message.role === 'custom' && message.customType === 'subagent_supervisor_request'
        && message.details?.expectsReply && typeof message.details.requestId === 'string') {
        current.supervisor.add(message.details.requestId);
      }
    }),
    pi.on('tool_result', (event) => {
      if (!current) return;
      const { toolName, input, details, isError } = event;
      if (toolName === 'bg_wait') {
        const reason = details?.wait?.reason;
        current.yielded = reason === 'supervisor_request' || reason === 'user_input';
      }
      if (isError) return;
      if (toolName === 'subagent_supervisor' && typeof details?.replyTo === 'string') {
        current.supervisor.delete(details.replyTo);
        current.yielded = false;
      }
      if (toolName !== 'subagent') return;
      const asyncId = details?.asyncId;
      if (current.started.has(asyncId) && current.started.get(asyncId) === details.asyncDir) {
        current.pending.add(asyncId);
      }
      if (input?.action === 'stop' && !input.childId && !input.drain) {
        const id = input.id ?? input.runId;
        current.started.delete(id);
        current.pending.delete(id);
      }
    }),
    pi.on('turn_end', (event, ctx) => {
      if (!current?.pending.size || current.yielded || current.supervisor.size || ctx.signal?.aborted
        || event.outcome !== 'completed' || event.message.role !== 'assistant' || event.message.stopReason !== 'stop'
        || event.continue || event.context.pendingMessages.length || event.toolResults.length
        || event.message.content.some((part) => part.type === 'toolCall')) return;
      const runIds = [...current.pending];
      if (current.reminders >= MAX_REMINDERS) {
        return { entries: [...event.entries, { type: 'custom', customType: AWAITED_GUARD_FAILURE_ENTRY,
          data: { runIds, error: 'The response stopped without collecting required delegated work. The results have been retained; continue the conversation to collect them.' } }] };
      }
      current.reminders += 1;
      return {
        entries: [...event.entries, {
          type: 'custom_message', customType: REMINDER, display: false, details: { runIds },
          content: `Required delegated results from this turn have not been collected. Use bg_wait with each exact run ID before finalizing: ${JSON.stringify(runIds)}. Then synthesize the results and finish the original request. If a wait yields for a user or supervisor decision, handle that decision first. Do not relaunch or poll the delegated work.`,
        }],
        continue: true,
      };
    }),
  ];
  return () => {
    current = null;
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
