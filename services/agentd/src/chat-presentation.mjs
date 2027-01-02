// Execution barriers and the human-facing response indicator are deliberately
// different: pending child work must fence adoption, not impersonate a reply.
export function chatActivity(conv, active, cancellation, failed) {
  if (cancellation === 'stopping' || cancellation === 'uncertain') return cancellation;
  if (conv?.session.isCompacting) return 'compacting';
  if (conv?.current || conv?.session.isStreaming || conv?.pendingMutations > 0) return 'responding';
  if (active) return 'background';
  if (cancellation === 'stopped') return 'stopped';
  return failed ? 'failed' : 'idle';
}

// Only project bounded tool metadata. Never proxy raw calls, hidden reasoning,
// arguments, tool results, attachments or the conversation's SSE history.
export function chatPresentation(branch, conv, active, cancellation) {
  const usage = conv?.session.getContextUsage?.();
  const model = conv?.session.model;
  const last = branch.findLast((e) => e.type === 'message')?.message;
  const failure = last?.stopReason === 'error' || Boolean(conv?.chatFailure);
  const activity = chatActivity(conv, active, cancellation, failure);
  const calls = new Map();
  let group = null;
  let savedModel, reasoning;
  const tools = [];
  let memoryEdits = 0;
  for (const { type, id, message, timestamp, modelId, provider, thinkingLevel } of branch) {
    if (type === 'model_change') savedModel = `${provider}/${modelId}`;
    if (type === 'thinking_level_change') reasoning = thinkingLevel;
    if (type !== 'message') continue;
    if (message.role === 'user') group = id;
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type !== 'toolCall' || !part.id) continue;
        calls.set(part.id, {
          id: part.id,
          tool: part.name,
          group,
          startedAt: timestamp,
        });
      }
    }
    if (message.role !== 'toolResult') continue;
    const name = message.toolName;
    if (!message.isError && name) {
      tools.push(name);
      if (['remember', 'correct_observation', 'retract_observation'].includes(name)) memoryEdits++;
    }
    const key = message.toolCallId ?? id;
    const call = calls.get(key) ?? {
      id: key,
      tool: name,
      group,
      startedAt: timestamp,
    };
    calls.set(key, {
      ...call,
      finishedAt: timestamp,
      exitCode: message.isError ? 1 : 0,
    });
  }
  const trace = [...calls.values()]
    .filter((c) => c.tool && (c.finishedAt || (activity === 'responding' && c.group === group)))
    .slice(-64);
  return {
    activity,
    failure,
    memoryEdits,
    tools: tools.slice(-8),
    trace,
    traceGroup: group,
    model: model ? `${model.provider}/${model.id}` : savedModel,
    reasoning: conv?.session.thinkingLevel ?? reasoning,
    contextPercent: Number.isFinite(usage?.percent) ? usage.percent : undefined,
    autoCompact: conv?.session.autoCompactionEnabled,
  };
}
