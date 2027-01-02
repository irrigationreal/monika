// Deterministic Responses fixture for subagents-workflow.mjs.
// The parent is identified by its explicit canary prompt tag. Child requests
// are identified by a task marker, not by their tool declarations: children
// intentionally do not receive the parent's orchestration tools.
const fs = require('node:fs');
const http = require('node:http');

const log = '/output/subagents-requests.jsonl';
const PARENT_TAG = 'SUBAGENTS_CANARY_PARENT_V2';
const FOLLOW_UP_TAG = 'SUBAGENTS_CANARY_FOLLOW_UP_V2';
const STOP_TAG = 'SUBAGENTS_CANARY_STOP_V2';
const CHILD_TAG = 'SUBAGENTS_CANARY_CHILD_V2';
let parentPhase = 'launch-awaited';
let callNumber = 0;
let awaitedRun;

// The harness releases each child lane only after observing the parent reach
// the intended boundary. Fixed sleeps would race SDK startup on CI.
const gates = new Map(['awaited', 'follow-up'].map(name => [name, { released: false, pending: new Set() }]));
function gatedResponse(res, name, text) {
  const gate = gates.get(name);
  if (gate.released) return textResponse(res, text);
  const send = () => textResponse(res, text);
  gate.pending.add(send);
  res.once('close', () => gate.pending.delete(send));
}

function badRequest(res, message) {
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message } }));
}

function schemaError(schema, at = '()') {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.type === 'object') {
    if (schema.additionalProperties !== false) return `additionalProperties must be false at ${at}`;
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    for (const key of Object.keys(properties)) {
      if (!required.has(key)) return `required is missing ${key} at ${at}`;
      const nested = schemaError(properties[key], `${at}.${key}`);
      if (nested) return nested;
    }
  }
  if (schema.items) return schemaError(schema.items, `${at}[]`);
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    for (const [index, item] of (schema[key] ?? []).entries()) {
      const nested = schemaError(item, `${at}.${key}[${index}]`);
      if (nested) return nested;
    }
  }
  return null;
}

function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => allStrings(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => allStrings(item, out));
  return out;
}

function findRunId(value) {
  const text = allStrings(value).join('\n');
  return text.match(/(?:run[_-])?[0-9a-f]{8}-[0-9a-f-]{27,}/i)?.[0]
    ?? text.match(/run[-_][A-Za-z0-9-]{8,}/)?.[0]
    ?? null;
}

function response(res, body) {
  const id = `resp_canary_${++callNumber}`;
  const base = {
    id, object: 'response', status: 'completed', model: 'schema-smoke', output: [],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  };
  const events = [
    { type: 'response.created', response: { ...base, status: 'in_progress' } },
    ...(body.output ?? []).flatMap((item, index) => [
      { type: 'response.output_item.added', output_index: index, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : {}) } },
      ...(item.type === 'message' ? [{ type: 'response.output_text.delta', output_index: index, content_index: 0, delta: item.content?.[0]?.text ?? '' }] : []),
      { type: 'response.output_item.done', output_index: index, item },
    ]),
    { type: 'response.completed', response: body },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end('data: [DONE]\n\n');
}

function textResponse(res, text) {
  response(res, { id: 'ignored', object: 'response', status: 'completed', output: [{
    id: `msg_${callNumber}`, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }] });
}

function functionResponse(res, name, args, text = '') {
  const callId = `call_canary_${callNumber + 1}`;
  const output = [];
  if (text) output.push({
    id: `msg_${callNumber}`, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  });
  output.push({
    id: `fc_${callNumber}`, type: 'function_call', call_id: callId, name,
    arguments: JSON.stringify(args), status: 'completed',
  });
  response(res, { id: 'ignored', object: 'response', status: 'completed', output });
}

const FIRST_WORKFLOW = `const lanes = await Promise.all([
  runs.run("first-scout", { label: "parallel-first-scout", agent: "scout", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} FIRST: return CANARY_ALLOW." }),
  runs.run("first-researcher", { label: "parallel-first-researcher", agent: "researcher", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} FIRST: return CANARY_ALLOW." })
]);
const allowed = lanes.every((child) => child.ok === true && child.output.includes("CANARY_ALLOW"));
if (allowed) {
  const conditional = await runs.run("first-conditional", { label: "conditional", agent: "planner", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} CONDITIONAL: return CONDITIONAL_CANARY_OK." });
  return { parallel: lanes.map((child) => child.output), conditional: conditional.output, conditionalRan: true };
}
return { parallel: lanes.map((child) => child.output), conditionalRan: false };`;

const FOLLOW_UP_WORKFLOW = `const child = await runs.run("follow-up-child", { label: "delayed-follow-up", agent: "scout", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} FOLLOW_UP: return the fixture result." });
return { child: child.output };`;

const STOP_WORKFLOW = `const children = await Promise.all([
  runs.run("stop-scout", { label: "parallel-stop-scout", agent: "scout", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} STOP: hold briefly and return STOP_CANARY." }),
  runs.run("stop-researcher", { label: "parallel-stop-researcher", agent: "researcher", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} STOP: hold briefly and return STOP_CANARY." })
]);
if (children.every((child) => child.ok === true && child.output.includes("STOP_CANARY"))) {
  const conditional = await runs.run("stop-conditional", { label: "conditional-stop", agent: "planner", model: "mock-openai/schema-smoke", task: "${CHILD_TAG} STOP-CONDITIONAL: return STOP_CONDITIONAL." });
  return { children: children.map((child) => child.output), conditional: conditional.output };
}
return { children: children.map((child) => child.output), conditionalRan: false };`;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return;
  }
  if (req.method === 'POST' && req.url?.startsWith('/control/release/')) {
    const gate = gates.get(req.url.slice('/control/release/'.length));
    if (!gate || gate.released) return badRequest(res, 'unknown or already released fixture gate');
    gate.released = true;
    for (const send of gate.pending) send();
    gate.pending.clear();
    res.writeHead(204); res.end(); return;
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404); res.end(); return;
  }
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    let request;
    try { request = JSON.parse(raw); } catch (error) { res.writeHead(400); res.end(JSON.stringify({ error: { message: String(error) } })); return; }
    fs.appendFileSync(log, `${JSON.stringify(request)}\n`);
    const tools = request.tools ?? [];
    for (const tool of tools) {
      if (tool.type === 'function' && tool.strict === true) {
        const error = schemaError(tool.parameters);
        if (error) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `invalid strict schema ${tool.name}: ${error}` } })); return; }
      }
    }
    const input = request.input ?? [];
    const userStrings = allStrings(input.filter(item => item?.role === 'user'));
    const hasSubagent = tools.some(tool => tool.name === 'subagent');
    const hasWait = tools.some(tool => tool.name === 'bg_wait');
    // A forked child can inherit the parent's declarations. Recognize an
    // explicit child task line, not tools or incidental mentions in results.
    const childTask = userStrings.findLast(value => value.split('\n').some(line =>
      line.startsWith(`${CHILD_TAG} `) || line.startsWith(`Task: ${CHILD_TAG} `)));
    if (childTask) {
      if (childTask.includes(`${CHILD_TAG} FIRST:`)) return gatedResponse(res, 'awaited', 'CANARY_ALLOW');
      if (childTask.includes(`${CHILD_TAG} CONDITIONAL:`)) return textResponse(res, 'CONDITIONAL_CANARY_OK');
      if (childTask.includes(`${CHILD_TAG} FOLLOW_UP:`)) return gatedResponse(res, 'follow-up', 'CANARY_FOLLOW_UP_RESULT');
      if (childTask.includes(`${CHILD_TAG} STOP-CONDITIONAL:`)) return textResponse(res, 'STOP_CONDITIONAL');
      if (!childTask.includes(`${CHILD_TAG} STOP:`)) return badRequest(res, 'unknown child task');
      // Keep stop-canary children pending until canonical cancellation.
      const timer = setTimeout(() => textResponse(res, 'STOP_CANARY'), 180_000);
      res.once('close', () => clearTimeout(timer));
      return;
    }

    if (!hasSubagent || !hasWait) return badRequest(res, 'parent canary requires subagent and bg_wait');
    const latestOutput = input.filter(item => item?.type === 'function_call_output').at(-1)?.output;
    const hasUserText = text => userStrings.some(value => value.includes(text));
    const launch = (script, deliveryDisposition) => functionResponse(res, 'subagent', {
      workflow: true, async: true, ...(deliveryDisposition && { deliveryDisposition }),
    }, `\n\`\`\`js workflow\n${script}\n\`\`\``);
    switch (parentPhase) {
      case 'launch-awaited':
        if (!hasUserText(PARENT_TAG)) return badRequest(res, `parent canary tag ${PARENT_TAG} missing`);
        parentPhase = 'premature-stop';
        return launch(FIRST_WORKFLOW);
      case 'premature-stop':
        awaitedRun = findRunId(latestOutput);
        if (!awaitedRun) return badRequest(res, 'awaited workflow receipt missing run id');
        parentPhase = 'awaited-guard';
        return textResponse(res, 'CANARY_PREMATURE_STOP');
      case 'awaited-guard':
        if (!userStrings.some(text => text.includes('bg_wait') && text.includes(awaitedRun))) {
          return badRequest(res, 'parent was not resumed with an exact bg_wait reminder');
        }
        parentPhase = 'awaited-action';
        return functionResponse(res, 'bg_wait', { id: awaitedRun, timeoutMs: 60000 });
      case 'awaited-action': {
        const output = allStrings(latestOutput).join('\n');
        if (!output.includes(`Awaited result top:${awaitedRun}`) || !output.includes('CONDITIONAL_CANARY_OK')) {
          return badRequest(res, 'bg_wait did not provide the claimed conditional workflow result');
        }
        parentPhase = 'awaited-final';
        return functionResponse(res, 'bash', { command: "printf '%s\\n' CANARY_PARENT_ACTION_AFTER_CLAIM > /tmp/canary-parent-action" });
      }
      case 'awaited-final':
        parentPhase = 'launch-follow-up';
        return textResponse(res, 'CANARY_AWAITED_OK');
      case 'launch-follow-up':
        if (!hasUserText(FOLLOW_UP_TAG)) return badRequest(res, `parent canary tag ${FOLLOW_UP_TAG} missing`);
        parentPhase = 'follow-up-detached';
        return launch(FOLLOW_UP_WORKFLOW, 'follow_up');
      case 'follow-up-detached':
        if (!findRunId(latestOutput)) return badRequest(res, 'follow-up workflow receipt missing run id');
        parentPhase = 'follow-up-final';
        return textResponse(res, 'CANARY_FOLLOW_UP_DETACHED');
      case 'follow-up-final':
        if (!hasUserText('CANARY_FOLLOW_UP_RESULT')) return badRequest(res, 'parent continuation did not receive the delayed workflow result');
        parentPhase = 'launch-stop';
        return textResponse(res, 'CANARY_FOLLOW_UP_OK');
      case 'launch-stop':
        if (!hasUserText(STOP_TAG)) return badRequest(res, `parent canary tag ${STOP_TAG} missing (unexpected continuation)`);
        parentPhase = 'stop-final';
        return launch(STOP_WORKFLOW, 'silent');
      case 'stop-final':
        parentPhase = 'done';
        return textResponse(res, 'CANARY_STOP_WORKFLOW_STARTED');
      default:
        return badRequest(res, `unexpected parent model request after ${parentPhase}`);
    }
  });
});
server.listen(7777, '0.0.0.0');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
