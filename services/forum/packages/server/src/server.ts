import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import Fastify from 'fastify';

import { MessageDraftService, MessageTemplateService, NotepadService } from '@irrigationreal/codex-forum-core';

import { createAdapterRegistry } from './adapters/adapterRegistry';
import { AgentBridge } from './agentBridge';
import { registerApiErrorHandler } from './apiErrorHandler';
import { assertCorsCredentialsConfiguration, isTrustedCookieRequest } from './auth/csrf';
import { SqliteOneTimeLinkIssuer } from './auth/oneTimeLinks';
import { loadFeatureFlags } from './config';
import { ForumQueries } from './core/queries';
import { createCoreServices } from './core/services';
import { bootstrap, migrate, openDb } from './db';
import { EchsClient } from './echsClient';
import { InMemoryMessageTamperLayer } from './messageTamper';
import { createModelCatalog } from './modelCatalog';
import { SqliteForumAnalyticsReadModel } from './readModels/analyticsReadModel';
import { SqliteStatsReadModel } from './readModels/statsReadModel';
import { SqliteMessageDraftRepository } from './repositories/sqliteMessageDraftRepository';
import { SqliteMessageTemplateRepository } from './repositories/sqliteMessageTemplateRepository';
import { SqliteNotepadRepository } from './repositories/sqliteNotepadRepository';
import { registerAdapterRoutes } from './routes/adapterRoutes';
import { registerAdminRoutes } from './routes/adminRoutes';
import { registerAnalyticsRoutes } from './routes/analyticsRoutes';
import { registerAttachmentRoutes } from './routes/attachmentRoutes';
import { registerAuthRoutes } from './routes/authRoutes';
import { registerChatRoutes } from './routes/chatRoutes';
import { registerForumRoutes } from './routes/forumRoutes';
import { registerMessageDraftRoutes } from './routes/messageDraftRoutes';
import { registerMessageTemplateRoutes } from './routes/messageTemplateRoutes';
import { registerTemporaryChatRoutes } from './routes/temporaryChatRoutes';
import { registerNotepadRoutes } from './routes/notepadRoutes';
import { registerNotificationRoutes } from './routes/notificationRoutes';
import { registerProfileRoutes } from './routes/profileRoutes';
import { registerRobotRoutes } from './routes/robotRoutes';
import { registerSearchRoutes } from './routes/searchRoutes';
import { createSecretBroker } from './secretBroker';
import { registerSecretRoutes } from './routes/secretRoutes';
import { registerSystemRoutes, sendReadiness } from './routes/systemRoutes';
import { registerTenantRoutes } from './routes/tenantRoutes';
import { registerWebhookRoutes } from './routes/webhookRoutes';
import {
  API_BASE_URL,
  API_PREFIX,
  AVATARS_DIR,
  BASE_INSTRUCTIONS,
  BASE_URL,
  BOOTSTRAP_ADMIN_DISPLAY_NAME,
  BOOTSTRAP_ADMIN_PASSWORD,
  BOOTSTRAP_ADMIN_USERNAME,
  CORS_CREDENTIALS,
  CORS_ORIGINS,
  DB_PATH,
  DEFAULT_WEB_IDENTITY_AVATAR_URL,
  DEFAULT_WEB_IDENTITY_DISPLAY_NAME,
  DEFAULT_WEB_IDENTITY_ID,
  DEFAULT_WEB_IDENTITY_USERNAME,
  DEVELOPER_INSTRUCTIONS,
  DISCORD_BOT_TOKEN,
  DISCORD_GUILD_ID,
  ECHS_API_TOKEN,
  ECHS_BASE_URL,
  MATRIX_ACCESS_TOKEN,
  MATRIX_HOMESERVER_URL,
  MATRIX_USER_ID,
  MAX_ATTACHMENT_BYTES,
  MAX_CONCURRENT_TURNS,
  MAX_REQUEST_BODY_BYTES,
  MODEL,
  MODEL_CATALOG_TTL_MS,
  MONIKA_PI_SYNC_ENABLED,
  MONIKA_PI_SYNC_INTERVAL_MS,
  PASSWORD_LOGIN_ENABLED,
  PENDING_ATTACHMENTS_DIR,
  PORT,
  PROMPT_ENHANCER_ENABLED,
  REASONING_EFFORT,
  REDIS_URL,
  TRUST_PROXY,
  TTS_AVAILABLE,
  TTS_MAX_CHARS,
  TTS_SCRIPT,
  UPLOADS_DIR,
  UPLOAD_TEMP_DIR,
  USER_FILES_DIR,
  WORK_DIR,
} from './runtimeConfig';
import { AnalyticsService } from './services/analyticsService';
import { AutoRunDirector } from './services/autoRunDirector';
import { CloneService } from './services/cloneService';
import { CompactionService } from './services/compactionService';
import { DeploymentAdmissionCoordinator } from './services/deploymentAdmissionCoordinator';
import { actionablePostDispatchBlocker, nonIdleRobotStateBlocker } from './services/deploymentBlockerDiagnostics';
import { getEmailService } from './services/emailService';
import { FileStorageMaintenance } from './services/fileStorageMaintenance';
import { ForkService } from './services/forkService';
import { createForumShutdown } from './services/forumShutdown';
import { MaintenanceTracker } from './services/maintenanceTracker';
import { PiSessionSyncService } from './services/piSessionSyncService';
import { PostDispatchService } from './services/postDispatchService';
import { SseLifecycleRegistry } from './services/sseLifecycle';
import { normalizeApiPrefix, registerSpaFallback, registerStaticAssets } from './services/staticServing';
import { WebhookService } from './services/webhookService';
import { ForumStore } from './store';
import { RedisStreamBus, createStreamBus } from './streamBus';
import { createPersonaPrefacePlugin, createPromptEnhancerPlugin } from './tamperPlugins';
import { createAccessHelpers } from './utils/access';
import { hashPassword } from './utils/auth';
import { rateLimitKeyForRequest } from './utils/rateLimit';

import type { MessageTamperContext } from '@irrigationreal/codex-forum-core';
import type { FastifyPluginAsync } from 'fastify';

import type { ForumShutdownState } from './services/forumShutdown';

assertCorsCredentialsConfiguration(CORS_ORIGINS, CORS_CREDENTIALS);
const featureFlags = loadFeatureFlags();
const { db } = openDb({ path: DB_PATH });
migrate(db);
const messageDraftService = new MessageDraftService(new SqliteMessageDraftRepository(db));
const messageTemplateService = new MessageTemplateService(new SqliteMessageTemplateRepository(db));
const notepadService = new NotepadService(new SqliteNotepadRepository(db));
const maintenance = new MaintenanceTracker();
const runMaintenance = (label: string, task: () => Promise<unknown>) => {
  maintenance.run(async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[maintenance] ${label} failed`, error);
    }
  });
};
runMaintenance('draft expiry', () => messageDraftService.purgeExpired());
runMaintenance('notepad expiry', () => notepadService.purgeExpired());
const draftCleanupTimer = setInterval(
  () => {
    runMaintenance('draft expiry', () => messageDraftService.purgeExpired());
  },
  24 * 60 * 60 * 1000
);
draftCleanupTimer.unref();
const notepadCleanupTimer = setInterval(() => {
  runMaintenance('notepad expiry', () => notepadService.purgeExpired());
}, 60 * 1000);
notepadCleanupTimer.unref();
const bootstrapResult = bootstrap(db, {
  defaultWebIdentityId: DEFAULT_WEB_IDENTITY_ID,
  defaultWebIdentityUsername: DEFAULT_WEB_IDENTITY_USERNAME,
  defaultWebIdentityDisplayName: DEFAULT_WEB_IDENTITY_DISPLAY_NAME,
  defaultWebIdentityAvatarUrl: DEFAULT_WEB_IDENTITY_AVATAR_URL,
});
const store = new ForumStore(db);
void createCoreServices(db);
void new ForumQueries(db);
void new SqliteStatsReadModel(db);
const analyticsReadModel = new SqliteForumAnalyticsReadModel(db);
const recoveredRobotStates = store.resetRobotActivities('idle');
if (recoveredRobotStates > 0) {
  console.warn(`[RobotStop] source=startup_reset count=${recoveredRobotStates}`);
  console.warn(`Reset ${recoveredRobotStates} robot state(s) to idle on startup.`);
}
const bus = createStreamBus(featureFlags.useRedisStreamBus, REDIS_URL ?? undefined);
if (featureFlags.useRedisStreamBus && !REDIS_URL) {
  console.warn(
    'CODEX_FORUM_REDIS_STREAM_BUS is enabled but no REDIS_URL provided; falling back to in-memory stream bus.'
  );
}
if (bus instanceof RedisStreamBus) {
  await bus.connect();
}

if (!ECHS_BASE_URL) {
  throw new Error('MONIKA_AGENTD_BASE_URL or CODEX_FORUM_ECHS_BASE_URL is required for agent backend mode.');
}

const CHAT_EXPIRY_CLEANUP_INTERVAL_MS = 60_000;
const cleanupExpiredChatMessages = () => {
  const result = store.cleanupExpiredChatMessages();
  if (result.deleted > 0) {
    for (const expired of result.expiredMessages) {
      bus.emit(expired.roomId, {
        type: 'chat_message_expired',
        data: { roomId: expired.roomId, messageId: expired.id },
      });
    }
  }
};
cleanupExpiredChatMessages();
const chatCleanupTimer = setInterval(cleanupExpiredChatMessages, CHAT_EXPIRY_CLEANUP_INTERVAL_MS);
chatCleanupTimer.unref();

const autoRunDirector = new AutoRunDirector(store, bus, {
  workDir: WORK_DIR,
  apiBaseUrl: API_BASE_URL,
  defaultWorker: 'echs',
  defaultModel: MODEL,
  defaultReasoningEffort: REASONING_EFFORT ?? null,
  autoStartOnAssistantReply: false,
  echs: ECHS_BASE_URL
    ? {
        baseUrl: ECHS_BASE_URL,
        apiToken: ECHS_API_TOKEN,
      }
    : null,
});

// Bootstrap admin account if it doesn't exist
async function bootstrapAdminAccount(): Promise<void> {
  if (!PASSWORD_LOGIN_ENABLED) return;
  if (!BOOTSTRAP_ADMIN_USERNAME || !BOOTSTRAP_ADMIN_PASSWORD) {
    return;
  }
  const adminUsername = BOOTSTRAP_ADMIN_USERNAME.trim();
  if (!adminUsername) {
    return;
  }
  const adminPassword = BOOTSTRAP_ADMIN_PASSWORD;
  if (adminPassword.length < 8 || adminPassword.length > 1024) {
    throw new Error('CODEX_FORUM_BOOTSTRAP_ADMIN_PASSWORD must be between 8 and 1024 characters');
  }
  const adminDisplayName = BOOTSTRAP_ADMIN_DISPLAY_NAME.trim() || adminUsername;
  const existing = store.getIdentityByUsername(adminUsername);
  if (existing) {
    if (existing.kind !== 'admin') {
      throw new Error(
        `Refusing to promote non-admin identity ${existing.id} that already owns bootstrap username ${adminUsername}`
      );
    }
    return;
  }
  // Never adopt an identity by display name: public users control display names.
  // Create a distinct bootstrap administrator instead.
  const passwordHash = await hashPassword(adminPassword);
  const identity = store.createIdentityWithPassword(adminDisplayName, adminUsername, passwordHash, 'admin');
  console.log(`Created admin account: ${identity.display_name} (${identity.id})`);
}
await bootstrapAdminAccount();
if (!PASSWORD_LOGIN_ENABLED && !store.hasWebAuthnAdmin()) {
  throw new Error(
    'CODEX_FORUM_PASSWORD_LOGIN_ENABLED=0 requires at least one admin account with a registered WebAuthn credential'
  );
}
const apiPrefix = normalizeApiPrefix(API_PREFIX);
const linkIssuer = new SqliteOneTimeLinkIssuer(db, `${BASE_URL}${apiPrefix}`);
const webhookService = new WebhookService(store);
const emailService = getEmailService();
const tamperLayer = new InMemoryMessageTamperLayer<MessageTamperContext>();
tamperLayer.register(
  createPromptEnhancerPlugin({
    store,
    enabledByDefault: PROMPT_ENHANCER_ENABLED,
    defaultPriority: 5,
    defaultOnlyFirstMessage: true,
  })
);
tamperLayer.register(
  createPersonaPrefacePlugin({
    store,
    enabledByDefault: true,
    defaultPriority: 4,
    defaultOnlyFirstMessage: true,
  })
);
const echsClient = new EchsClient({ baseUrl: ECHS_BASE_URL, apiToken: ECHS_API_TOKEN });
const modelCatalog = createModelCatalog({
  echsClient,
  fallbackModels: [MODEL],
  cacheTtlMs: MODEL_CATALOG_TTL_MS,
});
const codex = new AgentBridge(store, bus, {
  model: MODEL,
  reasoningEffort: REASONING_EFFORT,
  workDir: WORK_DIR,
  apiBaseUrl: API_BASE_URL,
  baseInstructions: BASE_INSTRUCTIONS,
  developerInstructions: DEVELOPER_INSTRUCTIONS,
  tamperLayer,
  maxConcurrentTurns: MAX_CONCURRENT_TURNS,
  autoRunDirector,
  echs: {
    baseUrl: ECHS_BASE_URL,
    apiToken: ECHS_API_TOKEN,
  },
  tts: TTS_AVAILABLE
    ? {
        enabled: true,
        scriptPath: TTS_SCRIPT,
        uploadsDir: UPLOADS_DIR,
        maxChars: Number.isFinite(TTS_MAX_CHARS) ? TTS_MAX_CHARS : 2500,
      }
    : { enabled: false, scriptPath: TTS_SCRIPT, uploadsDir: UPLOADS_DIR },
});

const analyticsService = new AnalyticsService(analyticsReadModel, (input) => codex.getAnalytics(input));

// The Director should be able to kick the robot forward by posting a directive.
autoRunDirector.setRobotDispatcher(({ topicId, body, parentPostId, model, reasoningEffort }) =>
  codex.sendUserMessage(topicId, body, parentPostId, { model: model ?? null, reasoningEffort: reasoningEffort ?? null })
);

await codex.start();

const postDispatchService = new PostDispatchService(store, codex, {
  maxConcurrent: Math.max(1, Math.min(10, MAX_CONCURRENT_TURNS)),
});
const compactionService = new CompactionService(store, codex, postDispatchService);
const piSessionSync = MONIKA_PI_SYNC_ENABLED
  ? new PiSessionSyncService(db, {
      agentdBaseUrl: ECHS_BASE_URL,
      apiToken: ECHS_API_TOKEN,
      intervalMs: MONIKA_PI_SYNC_INTERVAL_MS,
      assistantProjections: codex.assistantProjectionService,
    })
  : null;
const cloneService = new CloneService(store, codex, {
  refresh: piSessionSync
    ? async (topicId) => {
        const link = store.getPiSessionLinkByTopic(topicId);
        if (!link) throw new Error('Linked canonical Pi session is unavailable');
        const result = await piSessionSync.refreshSession(link.pi_session_id);
        if (!result.ok || result.sessionsChecked !== 1)
          throw new Error(result.ok ? 'Linked canonical Pi session could not be exported' : result.message);
      }
    : undefined,
});
const forkService = new ForkService(store, codex, postDispatchService, {
  refreshBoundaries: piSessionSync
    ? async (topicId) => {
        const link = store.getPiSessionLinkByTopic(topicId);
        if (!link) throw new Error('Linked canonical Pi session is unavailable');
        const result = await piSessionSync.refreshSession(link.pi_session_id);
        if (!result.ok || result.sessionsChecked !== 1) {
          throw new Error(result.ok ? 'Linked canonical Pi session could not be exported' : result.message);
        }
      }
    : undefined,
  modelCatalog,
});

const getForumDeploymentBlockers = (includePiSync: boolean) => {
  const activeTurns = codex.listActiveTurns().length;
  const queuedTurns = codex.listQueuedTurns().length;
  const blockers = [] as ({ code: string } & Record<string, unknown>)[];
  if (activeTurns > 0) blockers.push({ code: 'active_robot_turns', count: activeTurns });
  if (queuedTurns > 0) blockers.push({ code: 'queued_robot_turns', count: queuedTurns });
  if (includePiSync && piSessionSync?.getStatus().running) blockers.push({ code: 'pi_session_sync_running' });
  const actionableDispatches = actionablePostDispatchBlocker(store);
  if (actionableDispatches) blockers.push(actionableDispatches);
  const activeCompactions = store.countActiveCompactionOperations();
  if (activeCompactions > 0) blockers.push({ code: 'active_compactions', count: activeCompactions });
  const activeForks = store.countPendingOrRunningForkOperations();
  if (activeForks > 0) blockers.push({ code: 'active_forks', count: activeForks });
  const activeClones = store.countPendingOrRunningCloneOperations();
  if (activeClones > 0) blockers.push({ code: 'active_clones', count: activeClones });
  const blockingRobotStates = nonIdleRobotStateBlocker(store);
  if (blockingRobotStates) blockers.push(blockingRobotStates);
  return blockers;
};

const deploymentAdmission = new DeploymentAdmissionCoordinator(store, piSessionSync, () =>
  getForumDeploymentBlockers(false)
);

// Load persisted maxConcurrentTurns from database
const savedMaxConcurrentTurns = store.getSystemSetting('maxConcurrentTurns');
if (savedMaxConcurrentTurns) {
  const parsed = Number(savedMaxConcurrentTurns);
  if (Number.isFinite(parsed) && parsed > 0) {
    codex.setMaxConcurrentTurns(parsed);
  }
}

try {
  const { reattached, missing } = await codex.reconcileLoadedThreads();
  const superseded = store.reconcilePostDispatchGenerations();
  if (reattached > 0 || missing > 0 || superseded > 0) {
    console.log(
      `Startup reconciliation reattached ${reattached} loaded conversation(s), marked ${missing} unloaded, and superseded ${superseded} stale dispatch(es).`
    );
  }
} catch (err) {
  console.warn(
    'Passive startup reconciliation failed; durable dispatch processing remains stopped:',
    err instanceof Error ? err.message : err
  );
  throw err;
}
const recoveredCompactions = compactionService.start();
const recoveredClones = cloneService.start();
const recoveredForks = forkService.start();
// Agentd quarantines unacknowledged children. Finish any immediately due
// materialization before sync can discover acknowledged children or dispatch can catch up.
await Promise.all([cloneService.waitForIdle(), forkService.waitForIdle()]);
piSessionSync?.start();
postDispatchService.start();
if (recoveredCompactions > 0) {
  console.warn(`Requeued ${recoveredCompactions} interrupted compaction operation(s) for canonical reconciliation.`);
}
if (recoveredForks > 0)
  console.warn(`Requeued ${recoveredForks} interrupted fork operation(s) for canonical reconciliation.`);
if (recoveredClones > 0)
  console.warn(`Requeued ${recoveredClones} interrupted clone operation(s) for canonical reconciliation.`);

const app = Fastify({ logger: true, bodyLimit: MAX_REQUEST_BODY_BYTES, trustProxy: TRUST_PROXY });
const access = createAccessHelpers(app, store);
const sseLifecycle = new SseLifecycleRegistry();
let fileStorageCleanupTimer: ReturnType<typeof setInterval> | null = null;
let producerStops: Promise<void>[] | null = null;
let preCloseStarted = false;
let shutdownStartedAt: number | null = null;
const shutdownState: ForumShutdownState = { forced: false };
const logShutdownPhase = (phase: string, phaseStartedAt: number, details: Record<string, unknown> = {}) => {
  app.log.info(
    {
      phase,
      phaseElapsedMs: Date.now() - phaseStartedAt,
      totalElapsedMs: shutdownStartedAt === null ? 0 : Date.now() - shutdownStartedAt,
      ...details,
    },
    'Forum shutdown phase completed'
  );
};
const beginPreClose = () => {
  if (preCloseStarted) return;
  preCloseStarted = true;
  shutdownStartedAt = Date.now();
  const phaseStartedAt = Date.now();
  const sseBefore = sseLifecycle.counts;

  // This phase must remain synchronous: close admissions, schedules, and
  // indefinite responses before Fastify starts waiting for HTTP drain.
  piSessionSync?.stop();
  deploymentAdmission.shutdown();
  clearInterval(draftCleanupTimer);
  clearInterval(notepadCleanupTimer);
  clearInterval(chatCleanupTimer);
  if (fileStorageCleanupTimer) clearInterval(fileStorageCleanupTimer);
  fileStorageCleanupTimer = null;
  maintenance.close();
  const sseAfter = sseLifecycle.closeAll();
  producerStops = [postDispatchService.stop(), compactionService.stop(), cloneService.stop(), forkService.stop()];
  for (const stop of producerStops) void stop.catch(() => undefined);
  logShutdownPhase('producer-fence', phaseStartedAt, {
    sseActiveBefore: sseBefore.active,
    sseActive: sseAfter.active,
    sseClosed: sseAfter.closed,
    sseClosedDuringFence: sseAfter.closed - sseBefore.closed,
  });
};
registerApiErrorHandler(app);
app.addHook('preClose', beginPreClose);
app.addHook('onClose', async () => {
  beginPreClose();
  let phaseStartedAt = Date.now();
  await piSessionSync?.waitForIdle();
  await Promise.all(producerStops ?? []);
  logShutdownPhase('producer-joins', phaseStartedAt);

  phaseStartedAt = Date.now();
  await maintenance.waitForIdle();
  logShutdownPhase('maintenance-join', phaseStartedAt);

  phaseStartedAt = Date.now();
  await autoRunDirector.stop();
  await codex.stop();
  logShutdownPhase('agent-join', phaseStartedAt);

  phaseStartedAt = Date.now();
  const forcedShutdownPreventsTeardown = () => {
    if (!shutdownState.forced) return false;
    app.log.error(
      { totalElapsedMs: shutdownStartedAt === null ? 0 : Date.now() - shutdownStartedAt },
      'Skipping durable teardown after forced shutdown deadline'
    );
    return true;
  };
  if (forcedShutdownPreventsTeardown()) return;
  if (bus instanceof RedisStreamBus) {
    await bus.close();
  }
  // An injected exit can return in tests, and the deadline can expire while
  // Redis is closing. Recheck immediately before the synchronous DB close.
  if (forcedShutdownPreventsTeardown()) return;
  try {
    db.close();
  } catch {
    // ignore duplicate close attempts during shutdown
  }
  logShutdownPhase('durable-cleanup', phaseStartedAt);
});

await app.register(cors, {
  origin: CORS_ORIGINS ?? true,
  credentials: CORS_CREDENTIALS,
});
await app.register(helmet, {
  // We render a Vue SPA and also intentionally allow some HTML rendering in posts
  // (sanitized client-side). Keep this conservative and avoid breaking the UI.
  contentSecurityPolicy: false,
});
app.addHook('onSend', async (_request, reply, payload) => {
  reply.header('x-content-type-options', 'nosniff');
  return payload;
});
await app.register(sensible);
const trustedOrigin = new URL(BASE_URL).origin;
app.addHook('onRequest', async (request) => {
  const auth = access.getCurrentUser(request);
  if (!isTrustedCookieRequest({ method: request.method, origin: request.headers.origin, trustedOrigin, auth })) {
    throw app.httpErrors.forbidden('Invalid request origin');
  }
});
await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES } });

// Ensure uploads directory exists
if (!existsSync(UPLOADS_DIR)) {
  mkdirSync(UPLOADS_DIR, { recursive: true });
}
if (!existsSync(UPLOAD_TEMP_DIR)) {
  mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
}
if (!existsSync(AVATARS_DIR)) {
  mkdirSync(AVATARS_DIR, { recursive: true });
}
if (!existsSync(USER_FILES_DIR)) {
  mkdirSync(USER_FILES_DIR, { recursive: true });
}
const fileStorageMaintenance = new FileStorageMaintenance(
  store,
  UPLOADS_DIR,
  USER_FILES_DIR,
  UPLOAD_TEMP_DIR,
  PENDING_ATTACHMENTS_DIR
);
runMaintenance('file storage startup', () => fileStorageMaintenance.run());
fileStorageCleanupTimer = setInterval(() => {
  runMaintenance('file storage', () => fileStorageMaintenance.run());
}, 60_000);
fileStorageCleanupTimer.unref();
// Expose only generated avatars from upload storage, plus the built Vue app.
// Other uploads remain behind authenticated routes. Hidden files are denied in
// both roots by the shared production registration.
const publicDir = process.env['CODEX_FORUM_PUBLIC_DIR'] ?? resolve(process.cwd(), '../../public');
const publicIndex = await registerStaticAssets(app, {
  avatarsDir: AVATARS_DIR,
  publicDir,
});

// Root health check (kept unprefixed for container health checks)
// Avoid duplicate registration when API_PREFIX is empty (system routes already register /healthz).
if (apiPrefix) {
  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_request, reply) => sendReadiness(() => codex.checkReadiness(), reply));
}

if (featureFlags.enableRateLimiting) {
  await app.register(rateLimit, {
    global: false,
    keyGenerator: (request) => rateLimitKeyForRequest(request, access),
  });
}

const adapterRegistry = createAdapterRegistry({
  store,
  bus,
  codex,
  defaultForumId: bootstrapResult.forumId,
  discord: {
    token: DISCORD_BOT_TOKEN,
    guildId: DISCORD_GUILD_ID,
  },
  matrix: {
    homeserverUrl: MATRIX_HOMESERVER_URL,
    accessToken: MATRIX_ACCESS_TOKEN,
    userId: MATRIX_USER_ID,
  },
});

const forumDeploymentStatus = () => {
  const activeTurns = codex.listActiveTurns().length;
  const queuedTurns = codex.listQueuedTurns().length;
  const piSync = piSessionSync?.getStatus() ?? { enabled: false, running: false, paused: false, intervalMs: null };
  const blockers = getForumDeploymentBlockers(true);
  return {
    safeToStop: blockers.length === 0,
    blockers,
    robot: { activeTurns, queuedTurns },
    piSessionSync: piSync,
    admission: deploymentAdmission.getStatus(),
  };
};

const registerApiRoutes: FastifyPluginAsync = async (api) => {
  registerSystemRoutes({
    app: api,
    modelCatalog,
    access,
    deploymentStatus: forumDeploymentStatus,
    deploymentAdmission,
    readiness: () => codex.checkReadiness(),
  });
  registerAuthRoutes({ app: api, store, featureFlags, linkIssuer, emailService, access });
  registerAdminRoutes({ app: api, store, db, access, codex, piSessionSync });
  registerAnalyticsRoutes({ app: api, access, service: analyticsService });
  registerForumRoutes({
    app: api,
    store,
    featureFlags,
    codex,
    webhookService,
    bus,
    postDispatchService,
    compactionService,
    cloneService,
    forkService,
    access,
    webIdentityId: bootstrapResult.webIdentityId,
  });
  registerChatRoutes({
    app: api,
    store,
    access,
    bus,
    sseLifecycle,
  });
  registerNotificationRoutes({ app: api, store, bus, access, sseLifecycle });
  registerAttachmentRoutes({ app: api, store, access });
  registerRobotRoutes({ app: api, store, codex, bus, access, autoRunDirector, sseLifecycle });
  registerProfileRoutes({ app: api, store, access });
  registerMessageDraftRoutes({ app: api, store, access, service: messageDraftService });
  registerTemporaryChatRoutes(api, access, echsClient, piSessionSync, store);
  registerNotepadRoutes({ app: api, access, service: notepadService });
  registerMessageTemplateRoutes({ app: api, access, service: messageTemplateService });
  registerSearchRoutes({ app: api, store, featureFlags, access });
  const broker = createSecretBroker(echsClient, process.env);
  registerSecretRoutes({ app: api, store, access, broker });
  registerAdapterRoutes({
    app: api,
    getDiscordBridge: adapterRegistry.getDiscordBridge,
    getMatrixBridge: adapterRegistry.getMatrixBridge,
    defaultForumId: bootstrapResult.forumId,
    access,
  });
  registerTenantRoutes({ app: api, store, access });
  registerWebhookRoutes({ app: api, store, access });
};

if (apiPrefix) {
  await app.register(registerApiRoutes, { prefix: apiPrefix });
} else {
  await app.register(registerApiRoutes);
}

registerSpaFallback(app, { apiPrefix, publicIndex });

await app.listen({ port: PORT, host: '0.0.0.0' });

const shutdown = createForumShutdown({ app, state: shutdownState });

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
