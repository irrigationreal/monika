import { isEchsDispatchNotAcceptedError, isEchsTransportError } from '../echsClient';

import type { UtteranceOrigin } from '@irrigationreal/codex-forum-core';

import type { AgentBridge } from '../agentBridge';
import type { PostDispatchRow } from '../db';
import type { ForumStore } from '../store';

const DEFAULT_INTERVAL_MS = 2_000;
const DEFAULT_MAX_CONCURRENT = 5;
const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [10_000, 30_000, 2 * 60_000, 5 * 60_000];
const DISPATCHING_STALE_MS = 5 * 60_000;
const TRANSPORT_RETRY_DELAYS_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000];

function retryAtForAttempt(attemptCount: number): string | null {
  if (attemptCount >= MAX_ATTEMPTS) return null;
  const delayMs = RETRY_DELAYS_MS[Math.max(0, Math.min(RETRY_DELAYS_MS.length - 1, attemptCount - 1))] ?? 5 * 60_000;
  return new Date(Date.now() + delayMs).toISOString();
}

export function transportRetryAtForAttempt(attemptCount: number, now: number = Date.now()): string {
  const index = Math.max(0, Math.min(TRANSPORT_RETRY_DELAYS_MS.length - 1, attemptCount - 1));
  return new Date(now + (TRANSPORT_RETRY_DELAYS_MS[index] ?? 5 * 60_000)).toISOString();
}

function isStaleDispatching(row: PostDispatchRow): boolean {
  if (row.status !== 'dispatching') return false;
  const at = row.last_attempt_at ? new Date(row.last_attempt_at).getTime() : 0;
  return at > 0 && Date.now() - at > DISPATCHING_STALE_MS;
}

export class PostDispatchService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningBatches = 0;
  private stopped = true;
  private readonly stopWaiters: (() => void)[] = [];
  private readonly activeTopics = new Set<string>();

  constructor(
    private readonly store: ForumStore,
    private readonly agent: AgentBridge,
    private readonly opts: { intervalMs?: number; maxConcurrent?: number } = {}
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      this.runProcessDue('timer');
    }, this.opts.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref();
    this.runProcessDue('startup');
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.runningBatches) return;
    await new Promise<void>((resolve) => this.stopWaiters.push(resolve));
  }

  wake(): void {
    if (this.stopped) return;
    this.runProcessDue('wake');
  }

  private runProcessDue(trigger: 'startup' | 'timer' | 'wake'): void {
    void this.processDue().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Post dispatch ${trigger} processing failed: ${message}`);
    });
  }

  private async processDue(): Promise<void> {
    // A slow preflight holds its topic and one slot, not the entire scheduler.
    // Selection and reservation are synchronous until dispatch's first await.
    if (this.stopped) return;
    this.runningBatches++;
    try {
      const maxConcurrent = Math.max(1, Math.trunc(this.opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT));
      const available = maxConcurrent - this.activeTopics.size;
      if (available <= 0) return;
      const due = this.store.listDuePostDispatches(maxConcurrent * 4);
      const selected: PostDispatchRow[] = [];
      const seenTopics = new Set<string>();
      for (const row of due) {
        if (selected.length >= available) break;
        if (this.activeTopics.has(row.topic_id) || seenTopics.has(row.topic_id)) continue;
        if (row.status === 'dispatching' && !isStaleDispatching(row)) continue;
        const pendingForTopic = this.store.listPendingPostDispatchesForTopic(row.topic_id);
        const now = Date.now();
        const recoveryCheckpoint = pendingForTopic.find(
          (pending) =>
            this.store.isCompactionRecoveryPost(pending.post_id) &&
            (!pending.next_attempt_at || new Date(pending.next_attempt_at).getTime() <= now)
        );
        if (this.store.hasCompactionFence(row.topic_id) && !recoveryCheckpoint) continue;
        const earliest = recoveryCheckpoint ?? pendingForTopic[0] ?? row;
        if (earliest.status === 'dispatching' && !isStaleDispatching(earliest)) continue;
        if (this.activeTopics.has(earliest.topic_id) || seenTopics.has(earliest.topic_id)) continue;
        selected.push(earliest);
        seenTopics.add(earliest.topic_id);
      }
      const results = await Promise.allSettled(selected.map((row) => this.dispatch(row)));
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    } finally {
      if (--this.runningBatches === 0) {
        for (const resolve of this.stopWaiters.splice(0)) resolve();
      }
    }
  }

  private async dispatch(row: PostDispatchRow): Promise<void> {
    this.activeTopics.add(row.topic_id);
    let claimToken: string | null = null;
    try {
      const post = this.store.getPost(row.post_id);
      const topic = this.store.getTopic(row.topic_id);
      if (this.store.hasCompactionFence(row.topic_id) && !this.store.isCompactionRecoveryPost(row.post_id)) return;
      if (!post || post.deleted_at) {
        this.store.markPostDispatchAbandoned(row.id, 'Post was deleted before dispatch.');
        return;
      }
      if (!topic || topic.status === 'locked' || topic.status === 'archived') {
        this.store.markPostDispatchAbandoned(row.id, 'Topic is no longer dispatchable.');
        return;
      }
      const cancellationActivity = this.store.getRobotState(row.topic_id)?.activity;
      if (cancellationActivity === 'stopping' || cancellationActivity === 'uncertain') {
        // Human content remains durable and pending; do not claim or cross the
        // robot boundary until canonical cancellation is resolved.
        return;
      }

      const pendingForTopic = this.store.listPendingPostDispatchesForTopic(row.topic_id);
      const dispatchingRecoveryCheckpoint = this.store.isCompactionRecoveryPost(row.post_id);
      const startIndex = pendingForTopic.findIndex((pending) => pending.id === row.id);
      if (startIndex < 0) return;
      const candidates = pendingForTopic.slice(startIndex);
      const originBoundary = candidates.findIndex((pending) => pending.origin_key !== row.origin_key);
      // An explicit policy transition is a configuration operation, not an
      // ordinary contributor. Keep it as the trigger for its own dispatch so
      // grouping cannot lose the requested value or apply it to another post.
      const policyBoundary = candidates.findIndex((pending) => pending.auto_compact !== null);
      const boundary =
        policyBoundary === 0
          ? 1
          : policyBoundary > 0
            ? policyBoundary
            : candidates.length;
      const groupBoundary = originBoundary < 0 ? boundary : Math.min(originBoundary, boundary);
      const group =
        dispatchingRecoveryCheckpoint || row.mode === 'fork-opening'
          ? [row]
          : candidates.slice(0, groupBoundary);
      const trigger = group.at(-1) ?? row;
      const claimed = this.store.claimPostDispatchGroup(group);
      claimToken = claimed?.claim_token ?? null;
      if (!claimed || !claimToken || !this.store.isPostDispatchClaimCurrent(trigger.id, claimToken)) return;
      const robotState = this.store.getRobotState(trigger.topic_id);
      const activeOrigin = this.store.getActiveTurnOrigin(trigger.topic_id);
      const sameActiveOrigin =
        activeOrigin?.generation === trigger.generation && activeOrigin.origin_key === trigger.origin_key;
      // A durable dispatch may alter an active Pi turn only when it belongs to
      // exactly the same normalized causal origin. Other surfaces are accepted
      // as follow-ups and settle in a later Pi turn.
      const mode =
        sameActiveOrigin &&
        (trigger.mode === 'steer' ||
          (trigger.mode === 'auto' && robotState && !['idle', 'stopped', 'error'].includes(robotState.activity)))
          ? 'steer'
          : 'queue';

      // Re-check the same claimed trigger immediately before crossing agentd.
      // An interrupt advances its durable topic generation and fences the group.
      if (!this.store.isPostDispatchClaimCurrent(trigger.id, claimToken)) return;
      const contributorPostIds = JSON.parse(claimed.contributor_post_ids_json) as string[];
      await this.agent.dispatchPostToAgent(trigger.topic_id, trigger.post_id, {
        mode,
        model: trigger.model,
        reasoningEffort: trigger.reasoning_effort,
        ...(trigger.auto_compact === null ? {} : { autoCompact: Boolean(trigger.auto_compact) }),
        dispatchId: trigger.id,
        generation: trigger.generation,
        contributorPostIds,
        origin: JSON.parse(claimed.origin_json) as UtteranceOrigin,
      });
      this.store.markPostDispatchDispatched(trigger.id, claimToken);
      this.store.clearRobotTurnError(trigger.topic_id);
    } catch (err) {
      const pending = this.store.listPendingPostDispatchesForTopic(row.topic_id);
      const claimed = pending.find((item) => item.claim_token === claimToken) ?? row;
      const latest = this.store.getPostDispatch(claimed.id) ?? claimed;
      const message = err instanceof Error ? err.message : String(err);
      // Agentd marks only failures proven to precede prompt-dispatch acceptance.
      // Draining additionally marks the exact identity safe to retry, so it stays
      // lifecycle-classified but uses the indefinite transport cadence. Other
      // not-accepted failures are terminal/manual. Markerless transport failures
      // remain ambiguous and retry behind Pi's dispatch fence.
      const notAccepted = isEchsDispatchNotAcceptedError(err);
      const safePreAcceptanceRetry = notAccepted && err.safeRetry;
      const transport = isEchsTransportError(err);
      const retryAt =
        safePreAcceptanceRetry || transport
          ? transportRetryAtForAttempt(latest.attempt_count)
          : notAccepted
            ? null
            : retryAtForAttempt(latest.attempt_count);
      if (claimToken)
        this.store.markPostDispatchFailed(latest.id, claimToken, message, {
          retryAt,
          classification: notAccepted ? 'lifecycle' : transport ? 'transport' : 'application',
        });
    } finally {
      this.activeTopics.delete(row.topic_id);
    }
  }
}
