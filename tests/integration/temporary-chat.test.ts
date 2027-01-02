import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { migrate } from '../../services/forum/packages/server/src/db.ts';
import { EchsClient } from '../../services/forum/packages/server/src/echsClient.ts';
import { PiSessionSyncService } from '../../services/forum/packages/server/src/services/piSessionSyncService.ts';
import { ForumStore } from '../../services/forum/packages/server/src/store.ts';

const requireFromForum = createRequire(new URL('../../services/forum/package.json', import.meta.url));
const Database = requireFromForum('better-sqlite3') as new (path: string) => any;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('Could not allocate test port'));
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function waitForHealth(baseUrl: string, exited: Promise<never>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await Promise.race([fetch(`${baseUrl}/healthz`), exited]);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for isolated agentd');
}

import { createServer as httpServer } from 'node:http';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';

test('temporary Pi history is excluded until adoption, then projects once under original authors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'temporary-chat-'));
  const agentDir = join(root, 'agent');
  const db = new Database(':memory:');
  migrate(db);
  const store = new ForumStore(db);
  const forum = store.createForum('Notes', undefined, root);
  const owner = store.createIdentity('Admin', 'admin').id;
  let calls = 0;
  const mock = httpServer(async (req, res) => {
    if (req.url?.endsWith('/models')) return res.end('{"data":[]}');
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const data = {
      id: 'mock',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'sample',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'A real reply.' }, finish_reason: 'stop' }],
    };
    res.end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
  });
  const modelPort = await freePort();
  mock.listen(modelPort, '127.0.0.1');
  try {
    await mkdir(agentDir);
    await writeFile(
      join(agentDir, 'models.json'),
      JSON.stringify({
        providers: {
          local: {
            baseUrl: `http://127.0.0.1:${modelPort}/v1`,
            api: 'openai-completions',
            apiKey: 'mock',
            models: [{ id: 'sample', name: 'Sample', contextWindow: 128000, maxTokens: 4096 }],
          },
        },
      }),
    );
    await writeFile(
      join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'local', defaultModel: 'sample' }),
    );
    const port = await freePort();
    let stoppingAgentd = false;
    let agentdOutput = '';
    const agentd = spawn(
      process.execPath,
      [new URL('../../services/agentd/src/server.mjs', import.meta.url).pathname],
      {
        env: {
          ...process.env,
          HOME: root,
          MONIKA_AGENTD_ATTACHMENT_ALLOWED_ROOTS: root,
          MEMSTORE_SOCKET: join(root, 'not-live.sock'),
          PI_CODING_AGENT_DIR: agentDir,
          PI_SUBAGENT_RUNTIME_ROOT: join(root, 'subagents', 'runtime'),
          PI_SUBAGENT_SESSION_ROOT: join(root, 'subagents', 'sessions'),
          PI_SUBAGENT_OPERATOR_ROOT: join(root, 'subagents', 'operator'),
          MONIKA_RUNTIME_INSTANCE_FILE: join(root, 'runtime-instance.json'),
          MONIKA_AGENTD_HOST: '127.0.0.1',
          MONIKA_AGENTD_PORT: String(port),
          MONIKA_AGENTD_MODEL_REFRESH_INTERVAL_MS: '0',
          PI_OFFLINE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    agentd.stdout.on('data', (chunk) => (agentdOutput += chunk.toString()));
    agentd.stderr.on('data', (chunk) => (agentdOutput += chunk.toString()));
    const unexpectedExit = new Promise<never>((_resolve, reject) => {
      agentd.once('exit', (code, signal) => {
        if (!stoppingAgentd) reject(new Error(`Isolated agentd exited ${code ?? signal}: ${agentdOutput}`));
      });
    });
    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      await waitForHealth(baseUrl, unexpectedExit);
      const client = new EchsClient({ baseUrl });
      const key = { id: randomUUID(), owner, forumId: forum.id };
      const chat = async (action: string, opts = {}) =>
        client.temporaryChat({ ...key, action, ...opts }) as Promise<any>;
      await chat('create', { text: 'Hello, world', cwd: root });
      assert.ok((await chat('read', { owner: randomUUID() })).error);
      let result = await chat('read');
      for (let i = 0; i < 100 && result.chat.active; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        result = await chat('read');
      }
      assert.equal(result.messages.at(-1)?.text, 'A real reply.', JSON.stringify(result));
      assert.equal(result.autoCompact, true);
      assert.equal(result.activity, "idle");
      assert.equal((await client.listPiSessions())?.sessions.length, 0);
      const meta = JSON.parse(
        await readFile(join(agentDir, 'sessions', '.temporary-chats', key.id, 'chat.json'), 'utf8'),
      );
      await client.closeConversation(meta.sessionId);
      const storagePath = join(root, 'note.txt');
      await writeFile(storagePath, 'sample');
      const input = {
        storagePath,
        filename: 'note.txt',
        mimeType: 'text/plain',
        sizeBytes: 6,
        sha256: createHash('sha256').update('sample').digest('hex'),
      };
      const upload = store.createUserFile({ ...input, identityId: owner });
      await chat('send', { text: 'Follow-up', attachments: [{ ...input, id: upload.id }] });
      result = await chat('read');
      for (let i = 0; i < 100 && result.chat.active; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        result = await chat('read');
      }
      assert.equal(result.autoCompact, true);
      assert.equal(result.messages[2].file.id, upload.id);
      assert.equal(result.messages[2].text, 'Follow-up');
      const promoted = await chat('promote', { title: 'Keep this' });
      assert.ok(promoted.sessionId, JSON.stringify(promoted));
      assert.deepEqual(await chat('promote', { title: 'Duplicate' }), promoted);
      const sync = new PiSessionSyncService(db, { agentdBaseUrl: baseUrl, intervalMs: 5000 });
      await sync.refreshSession(promoted.sessionId);
      await sync.refreshSession(promoted.sessionId);
      const link = store.getPiSessionLinkByPiSessionId(promoted.sessionId)!;
      const topic = store.getTopic(link.topic_id)!;
      assert.equal(topic.title, 'Keep this');
      assert.equal(topic.forum_id, forum.id);
      const posts = db.prepare('select * from posts where topic_id=? order by rowid').all(link.topic_id);
      assert.equal(posts.length, 4);
      assert.equal(posts[0].author_id, owner);
      assert.equal(promoted.sessionId, meta.sessionId);
      assert.equal(posts[2].body, 'Follow-up');
      assert.equal(store.listAttachmentsByPost(posts[2].id).length, 1);
      assert.equal(calls, 2);
    } catch (e) {
      console.error(agentdOutput);
      throw e;
    } finally {
      stoppingAgentd = true;
      agentd.kill();
      await new Promise((resolve) => agentd.once('close', resolve));
    }
  } finally {
    mock.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
