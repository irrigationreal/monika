import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const day = 86400000;

async function read(dir) {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, 'chat.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function write(dir, record) {
  const tmp = path.join(dir, randomUUID());
  await fs.writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
  await fs.rename(tmp, path.join(dir, 'chat.json'));
}

// The directory rename commits both the canonical transcript and its destination.
// Never let an incomplete adoption fall through to generic CLI classification.
export async function adoptionFor(root, filename, sessionId) {
  const dir = path.dirname(filename);
  if (!dir.startsWith(path.join(root, 'adopted-chats') + path.sep)) return undefined;
  const record = await read(dir);
  if (!record?.promotion || record.sessionId !== sessionId || record.file !== path.basename(filename))
    throw new Error('Missing chat adoption receipt');
  return record.promotion;
}

export function temporaryChats({ root, runtime, days = 7, now = Date.now }) {
  if (!Number.isFinite(days) || days <= 0) throw new Error('Invalid MONIKA_CHAT_RETENTION_DAYS');
  const temporary = path.join(root, '.temporary-chats');
  const durable = path.join(root, 'adopted-chats');
  const locks = new Set();
  async function ids() {
    try {
      return (await fs.readdir(temporary)).filter((id) => uuid.test(id));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  const expires = (record) => record.updated + days * day;
  function summary(record) {
    const { id, forumId, preview, updated } = record;
    return { id, forumId, preview, updated, expires: expires(record), active: runtime.active(record) };
  }
  async function run(body) {
    const { owner, action, forumId } = body;
    if (typeof owner !== 'string' || !owner) throw new Error('Missing chat owner');
    if (action === 'list') {
      const chats = [];
      for (const id of await ids()) {
        const record = await read(path.join(temporary, id));
        if (record?.owner === owner && (expires(record) > now() || runtime.active(record)))
          chats.push(summary(record));
      }
      return { chats: chats.sort((a, b) => b.updated - a.updated) };
    }
    const id = body.id;
    if (!uuid.test(id) || typeof id !== 'string') throw new Error('Invalid chat id');
    if (locks.has(id)) return { error: 'Chat busy. Try again shortly.' };
    locks.add(id);
    try {
      const dir = path.join(temporary, id);
      const destination = path.join(durable, id);
      let record = await read(dir);
      if (!record) {
        const adopted = await read(destination);
        if (adopted?.owner === owner && adopted.forumId === forumId && action === 'promote') {
          await archive(destination, adopted);
          return { sessionId: adopted.sessionId };
        }
        if (adopted || action !== 'create') return { error: 'Chat unavailable.' };
        await fs.mkdir(temporary, { recursive: true, mode: 0o700 });
        await fs.mkdir(dir, { mode: 0o700 });
        const session = await runtime.create(dir, body).catch(async (error) => {
          await fs.rm(dir, { recursive: true, force: true });
          throw error;
        });
        record = { id, owner, forumId, ...session, updated: now(), preview: body.text.slice(0, 100) };
        await write(dir, record);
      } else if (record.owner !== owner || record.forumId !== forumId) return { error: 'Chat unavailable.' };
      else if (action === 'create') return { chat: summary(record) };
      const file = path.join(dir, record.file);
      const active = runtime.active(record);
      if (body.cwd && path.resolve(body.cwd) !== record.cwd && ['send', 'steer'].includes(action))
        return { error: 'Context changed. Start a new chat.' };
      if (action === 'expire' || action === 'delete') {
        if (active || (action === 'expire' && expires(record) > now()))
          return { error: 'Chat still active.' };
        await runtime.close(record);
        await fs.rm(dir, { recursive: true });
        return { deleted: true };
      }
      if (!active && expires(record) <= now()) return { error: 'Chat expired.' };
      if (action === 'title') {
        const title = await runtime.title(runtime.messages(file)).catch(() => '');
        return { title: title || record.preview.split('\n')[0] };
      }
      let cancellation;
      if (action === 'stop') {
        cancellation = await runtime.stop(record, file);
        record.cancellation = cancellation.state;
        await write(dir, record);
      }
      if (action === 'promote') {
        if (active) return { error: 'Wait for the current response to finish.' };
        await runtime.close(record);
        const messages = runtime.messages(file);
        if (!messages.length) return { error: 'No messages to promote.' };
        record.promotion = {
          owner,
          forumId,
          title: body.title,
          messageIds: messages.map((m) => m.id),
          files: Object.fromEntries(
            messages.filter((m) => m.file).map((m) => [m.id, { id: m.file.id, length: m.text.length }]),
          ),
        };
        await write(dir, record);
        await fs.mkdir(durable, { recursive: true });
        await fs.rename(dir, destination);
        await archive(destination, record);
        return { sessionId: record.sessionId };
      }
      if (['create', 'send', 'steer'].includes(action)) {
        if (active && action !== 'steer') return { error: 'Chat already running.' };
        record.updated = now();
        await write(dir, record);
        await runtime.send(file, record, body);
        if (record.cancellation) {
          delete record.cancellation;
          await write(dir, record);
        }
      }
      const snapshot = await runtime.snapshot(file, record, cancellation);
      if (record.cancellation && snapshot.activity === 'stopped' && record.cancellation !== 'stopped') {
        record.cancellation = 'stopped';
        await write(dir, record);
      }
      return { chat: summary(record), ...snapshot };
    } finally {
      locks.delete(id);
    }
  }
  async function archive(dir, record) {
    if (record.archived) return;
    await runtime.archive(path.join(dir, record.file), record);
    await write(dir, { ...record, archived: true, preview: undefined });
  }
  async function sweep() {
    for (const id of await ids()) {
      try {
        const record = await read(path.join(temporary, id));
        if (record && expires(record) <= now())
          await run({ id, owner: record.owner, forumId: record.forumId, action: 'expire' });
      } catch {
        console.warn('[agentd] chat expiry deferred', id);
      }
    }
  }
  return { temporary, run, sweep };
}
