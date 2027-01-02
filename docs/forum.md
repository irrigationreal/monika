# Monika forum integration

This document owns the cross-service contract between the forum, agentd, canonical Pi sessions, and deployment lifecycle.
Forum product behavior and implementation details live beside the component in
[`services/forum/`](../services/forum/README.md); generic agentd behavior lives in
[`services/agentd/`](../services/agentd/README.md).

## Architecture

The forum must **not** embed Pi or talk to memstore directly. The separation is:

- `monika` container: Pi SDK/runtime, bundled extensions, stateful-memory,
  memstore, and `agentd`.
- `monika-forum` container: forum UI/API and forum metadata database only.
- `agentd`: a small HTTP/SSE service inside the Monika container exposing the API
  consumed by the forum bridge.

Pi JSONL sessions remain canonical for agent conversation state. Forum SQLite is
a projection/metadata layer for conversations—topics/posts, identities, uploads,
mapping tables, reactions, and sync state—and is authoritative for private
forum-native account state such as drafts and Notepad entries. Notepad entries are
not topics, Pi sessions, conversation projections, or memory origins.

Host mode has been removed. Pi tools operate inside the container by default; host
or infrastructure access should be explicit through SSH/`relocate`.

## Thread moves

Admins can move a topic between forums through `POST /admin/topics/:topicId/move`.
Moves are rejected with `409 Conflict` while an assistant response is active for
that topic; changing the forum/workspace underneath an in-flight Pi turn would
leave the forum metadata and canonical Pi session in different contexts.

Normal moves create a visible marker post, record a pending topic-move prompt,
reset the session's forum-context sync marker, and inject a `[THREAD MOVED
NOTICE]` into the next assistant turn so Pi receives the new forum instructions
and persona index.

Silent moves pass `silent: true`. They update the topic forum and external
surface mapping, but they do not create a marker post and do not queue a moved
notice. They also leave the Pi session/context sync fields untouched until a
later assistant turn actually runs in the new forum. If the topic is silently
moved away and then silently moved back before any assistant turn runs, the Pi
session context remains unchanged. If a later turn runs while the topic is in a
new forum, the bridge injects an internal `[FORUM CONTEXT REFRESH]` with the
current forum instructions and persona index before the user post.

Do not implement silent moves by inserting a `posts.silent = 1` marker. Silent
posts are still included in assistant catch-up context, so that would still alter
the canonical session.

## Secret management

The forum owns secret metadata and browser ownership checks; agentd owns encrypted custody by default. With [credentiald](../services/credentiald/README.md), the Forum backend selects its dedicated management endpoint at boot, never on a per-request fallback. Both **Admin → Secrets** (`/admin?section=secrets`) and `/admin/secrets` render the same management controls. Only browser-session administrators can manage agent connections via `/api/admin/agent-connections`. The personal `/secrets` route never loads agent connections or grants. The browser admin grant API is `/api/admin/secret-grants` (GET list and recent checkouts, PUT or DELETE by secret ID). Personal records are private by default. With credentiald, a browser administrator can separately grant the whole trusted runtime general access to their own secrets in Admin → Secrets. Only credentiald stores these grants and records checkouts.

Secret list/detail/admin responses are metadata-only and values are never persisted in forum SQLite. Agentd's internal broker uses the existing ECHS bearer token plus `MONIKA_AGENTD_SECRET_KEY` and exposes no plaintext HTTP response endpoint. General access is independent of post dispatch: the Forum does not authorize checkouts by topic or pass secrets in prompts. See [runtime grants](../services/credentiald/README.md#general-access).

## Component documentation

- [Forum UI/UX guide](../services/forum/docs/UI_UX_GUIDE.md) and [review checklist](../services/forum/docs/UI_UX_REVIEW.md) — design conventions, examples and acceptance
- [Monika-specific forum behavior](../services/forum/docs/MONIKA_BEHAVIOR.md) — homepage freshness and component provenance
- [Live trace architecture](../services/forum/docs/LIVE_TRACE.md) — event flow, redaction, checkpoints, rendering, and debugging
- [Codemode](codemode.md) — native tool scripts, bounded nested execution, and metadata-only trace projection
- [Forum README](../services/forum/README.md) — product overview, configuration, features, and local development
- [Forum deployment](../services/forum/docs/DEPLOYMENT.md) — authentication and forum-specific deployment
- [agentd README](../services/agentd/README.md) — runtime API, ownership, compaction, analytics, and daemon lifecycle
- [Subagents](subagents.md) — delegated execution, identity boundaries, provenance, cancellation, and recovery

## Delegated work

Agentd owns delegated waiting and continuation. An intermediate assistant stop
is not an idle signal: awaited work may continue within the same dispatch.
Only `agent_settled` concludes it; exhausted collection reminders produce a
turn error. Live `follow_up` work starts a separate canonical turn, attributed
on the outward item, not on every message in its session. Forum never wakes
Pi from history, tool activity or a pending result. Admin Trace labels a running
`bg_wait` as waiting for background work; the end of a wait alone does not
establish task success.

## Admin analytics

`/admin/analytics` is an admin-only deployment view composed from two sources.
The forum queries its own projection for distinctive vocabulary and resolves the
allowlist of canonical Pi session IDs through `pi_session_links → topics →
forums`. It sends only that allowlist and a bounded UTC window to agentd's
internal `POST /v1/admin/analytics/query` endpoint. The browser never calls
agentd or reads Pi JSONL directly. No analytics tables, memstore queries, or
model calls are involved.

Agentd scans only the active branch of allowlisted parent sessions and returns
aggregate data. A successful assistant response is a terminal `stop`/`length`
message with visible text and positive usage; interim tool-call messages are
excluded. Token footprint is the median summed usage for that population. Tool
failure rates use paired tool results with explicit boolean outcomes, normalize
only bounded operation labels, and require five samples for the headline.
`relocate_status`, `relocate_remote`, and `relocate_local` are separate operations;
compound shell calls with multiple recognized command occurrences are `bash:mixed`.
The runtime response includes only an immutable image commit and creation timestamp
(or explicit nulls for local/unversioned builds), so deployment boundaries can be
selected without exposing host or registry metadata. Tool rows also expose allowlisted
backend (`local`, `relocated_ssh`, `locked_ssh`, or `unknown`) and outcome counts (`success`, `no_match`, invalid input, not found,
dependency, transport, cancellation, timeout, or generic execution). Older tool
results without structured provenance remain `unknown` rather than being guessed.
Errors use fixed categories and count distinct affected turns without returning
raw errors. Parent-blocked p95 is the nearest-rank p95 of matched
`subagent_wait`/`bg_wait` result-message elapsed time from 0 through 24 hours; it is an
observed timestamp proxy, not exact execution duration. Delegation rates exclude
active, uncertain, malformed, or unproven-success lifecycle records. Historical
delegation coverage is bounded by lifecycle-artifact retention.

Model-vendor usage uses the same successful-response population and UTC day or
Monday-based week buckets. Analytics presets begin at UTC midnight so a 30-day
daily view has exactly 30 calendar buckets; the current day and any clipped week
remain explicitly marked as partial. Agentd schema version 2 preserves each
bucket's aligned calendar start/end separately from its observed `[from,to)`
interval and records the aggregate generation time, which remains stable across
process-local cache hits.

Distinctive vocabulary uses non-deleted, non-silent
forum posts in the selected range, separates human/admin from
robot/persona/system authors, and removes forum envelopes, code, URLs, markup,
and deterministic stopwords. Version 1 ranks repeated terms by a
corpus-relative smoothed log-rate score and returns no excerpts.

Tool-result history is not retroactively rewritten. Sessions created before the
relocate reliability fix may contain successful SSH transitions recorded as
theme-initialization errors and genuine textual `RELOCATE FAILED` results recorded
as successes. Operation/backend/outcome dimensions make that contaminated cohort
visible, but post-fix reliability should be evaluated from the new runtime deployment
boundary rather than by reinterpreting canonical history.

The agentd result cache is process-local and expires after 30 seconds by default.
If agentd is unavailable, the forum returns vocabulary with an explicit runtime
unavailable state rather than manufacturing zero operational metrics. Responses
contain no prompts, commands, paths, raw errors, session/tool/run IDs, or post
text. Forum presentation behavior is documented beside the component in
[`services/forum/README.md`](../services/forum/README.md).

## Temporary Monika Chat

Start from the signed-in home composer or bookmark `/chat`. Open chat expands
an unsent message, including its file and manual selection. A session only
starts on first send. `/chat/:chatId` resumes an exchange; old `/talk` links
redirect. Member rooms remain at `/rooms` and `/rooms/:roomId`; unmatched old
chat IDs are checked against visible rooms. The room API has not moved.

On a new `/chat` page, the faint signal pulses once when a valid send begins.
It acknowledges the attempt, not delivery. The signal stays still until send,
skips animation with reduced motion, and is omitted on short screens and in
the home composer. Sending does not publish a forum post; use **Create thread**
to publish the exchange.

Use **Recent** on small screens or the sidebar on desktop. On desktop Enter
sends by default; Shift+Enter inserts a newline. On touch devices use Send.
Ctrl/Cmd+Enter also sends. The **Chat** link opens Monika Chat. New chats use the forum catalog default
and Medium thinking where supported. Resuming preserves the session model and
thinking level. Changing them applies to the next ordinary send, never a steer.
**Remember for new chats** saves an explicit device-local preference for this
user; **Use site defaults** clears it. Keyboard preferences are also local. Unsent text and a single selected file
(picker, drop or paste) stay in tab memory across in-app navigation, not
reload or logout. While a reply is active, Send becomes Steer.

Temporary sessions automatically compact context on creation and reopen; this
is independent of the global Pi setting and the eventual thread policy. Context
usage is an estimate. Compaction, a live response, and background work have
separate indicators. Stop requests cancellation; wait for confirmation before
sending again. If termination is uncertain, inspect the workload or retry Stop.
Pending delegation can still block deletion or publication after a reply ends.

Administrators can open **Trace** for up to 64 recent tool calls, with a live
preview on larger screens. Chat shows names, times and status, not arguments,
outputs or hidden reasoning. Members see activity and memory-update counts.

### Configuring chat context

Use **Admin → Chat Settings** to inspect, replace or clear the single site
fallback. An archived or inaccessible default cannot route that user's draft.
Without a usable default, unmatched drafts require manual selection.

In **Admin → Forums**, create or edit a forum and use the Monika Chat fields.
**Upgrade:** no installation vocabulary or default is seeded. Select one
fallback forum for the site and enter project aliases (commas or newlines,
up to 200 terms of 100 characters each). Selecting a new default replaces the
old one atomically. Use the local test field to preview unsaved edits against
active forums. Terms are visible to eligible users; do not enter secrets.
Disabling automatic matching excludes the forum name and aliases, not manual
selection or an explicitly chosen fallback. Reload open composers after edits.

The list response includes policies only for active, visible forums where
the user can create topics. Drafts are scored locally against full names and
terms as Unicode word sequences, ignoring case and punctuation. Longest phrases
win at a position. Distinct words score two points and phrases three; a lead
of at least two is required. Otherwise the accessible site default applies,
or manual selection is required. The status line explains the result. Manual
selection sticks until **Use automatic**. If submitting before the indicator
settles changes the proposed destination, review and send again.

The context is fixed on send:
it selects the forum's working directory (including applicable `AGENTS.md`),
pre-prompt and eventual destination. Forums without a cwd use a neutral working
directory. **The selected forum does not receive the exchange yet.**

Open a recent chat to continue it, stop a response, steer, delete the history
or choose **Turn into forum thread**. Check the audience and edit the suggested
title before confirming: this publishes **the whole active exchange**, not just
the last message. Promotion needs enabled Pi sync and an idle session. It does
not send historical messages back to the model. Continue in the resulting topic.
If a response is lost, check the destination and retry the same promotion rather
than creating a second thread. Until adoption commits, a failed promotion leaves
the chat temporary. Once committed, ordinary background sync can finish publication.

**Temporary history is not private browsing.** Opening a chat requires its owner’s
browser session and access to the context. Normal Monika identity, tools, recall
and curated observations remain available; deliberate memories can outlive the
transcript and contribute to other sessions. The UI reports memory-tool activity;
recent tool names are admin-only. Tools, external work, delegated execution records,
model providers and backups have independent retention. User uploads use private
User Files with a separate one-week lifetime; promote before the upload expires to
associate available files with posts. Deleting a chat doesn't undo work or delete
User Files, observations or repository state. There is no workspace cleanup here.

### Storage and recovery

`POST /api/temporary-chat` validates browser identity, write scope, forum access
and file ownership. The forum forwards a scoped request to agentd, never a
browser-supplied path or owner. Agentd keeps Pi JSONL and lifecycle metadata
in `sessions/.temporary-chats/<chat-id>/` under the Pi agent directory. These
sessions are excluded from ordinary discovery and transcript ingestion. List and
read do not refresh the deadline. A sweep runs every five minutes; active work
and unresolved delegation can delay reclamation. Reads of expired, idle chats
are denied even before the next sweep. Expiration is not secure disk erasure.

Promotion closes the temporary runtime, binds the title, destination, author and
historical message IDs to an adoption receipt, then atomically renames the directory
into `sessions/adopted-chats/`. Keep both directories on the same filesystem and
preserve the receipt with the session. Agentd reopens the **same Pi ID** at its new
path for normal shutdown archival. The sync service uses the receipt to project
historical messages with their original attribution; future CLI continuations are
not attributed to the chat owner. The separate bulk CLI importer skips these
sessions. A retry uses the existing adoption and Pi links. Forum SQLite stores no
parallel temporary transcript. An adoption with a missing receipt is not eligible
for generic CLI import.

## Forum integration state

The live standalone forum DB is `runtime/forum/data.db`; uploads are under
`runtime/forum/uploads/`. Inside the containers these appear as `/forum/data.db`
and `/forum/uploads/`.

Implemented in `services/forum`:

- `pi_import_runs`, `pi_session_links`, and `pi_message_links` tables.
- Forum replies in linked/imported topics call `POST /v1/conversations/open` and
  continue the canonical Pi session instead of creating a parallel session.
- When ordinary durable post dispatch creates a canonical conversation, it uses its
  dispatch ID as agentd `creation_id` together with `durable_session: true`. Agentd
  records the intended session ID/path under its
  dedicated persistent creation-operation root before writing the invisible canonical
  anchor, then returns that exact anchored session on a same-request retry. A `creating`
  record is adopted only when that intended file contains both the matching anchor and completed-creation markers (written after lineage);
  missing or ambiguous evidence fails closed and never manufactures a replacement orphan.
  Only then does the forum write `pi_session_links`. Non-dispatch operations never create
  canonical state: they reopen an existing link, or repair a missing derived link solely
  from a currently loaded conversation that supplies both canonical ID and path.
- Durable post dispatch is strictly ordered per topic: a delayed head cannot be bypassed by a newer due row. Agentd adds
  `dispatch_acceptance: "not_accepted"` only when failure is provably before prompt dispatch acceptance (including
  conversation initialization and synchronous message preparation before Pi acceptance). Agentd adds the separate
  `dispatch_retry: "safe"` marker for draining and for an explicit auto-compaction transition that raced a newly
  active conversation; only that explicit combination retains the same durable dispatch for indefinite automatic retry
  at the transport cadence while remaining lifecycle-classified. Other not-accepted failures are terminal/manual.
  Ordinary dispatches omit `auto_compact`; a reply changes the policy only when it explicitly includes the setting, and
  agentd admits that change at the canonical prompt boundary. The post author or an admin can retry a failed current-generation dispatch through the existing
  post-dispatch endpoint; retry crosses deployment admission and the admin topic indicator exposes the action. The durable
  post, canonical links, and creation ledger remain intact. Markerless 5xx, reset, timeout,
  and network outcomes remain ambiguous: they retain the exact dispatch ID, generation, normalized origin, and ordered
  contributors indefinitely, with deterministic retries at about 30 seconds, 60 seconds, two minutes, then a five-minute
  cap. Status alone never proves non-acceptance. Claims and outcomes append immutable audit rows transactionally with
  mutable dispatch state. An admin-only topic projection exposes in-flight claims (including the first), delayed or
  terminal state and bounded sanitized attempt history beneath the source post. Polling continues only while unsettled.
- Cold starts and reopens can perform full memory retrieval before Pi accepts a prompt. Only a matching live
  `memory_retrieval` signal on the conversation stream renews the message request's 30-second silence timer;
  renewals stop 200 seconds after request start. An active signal expires from the projection after 12 seconds
  without a refresh, on explicit end or when the request settles. Without proof of retrieval, active claims and
  ambiguous transport retries show a saved reply awaiting confirmation, not a diagnosis of runtime failure.
  A slow dispatch occupies one concurrency slot and fences its own topic; other topics can use free slots.
  Shutdown joins all outstanding batches. No progress event replaces the canonical preflight fence.
- Background sync worker is enabled by default:
  - `MONIKA_PI_SYNC_ENABLED=1`
  - `MONIKA_PI_SYNC_INTERVAL_MS=5000`
- Sync polls agentd list/export endpoints, indexes canonical entry topology,
  imports active-branch messages idempotently, and reconciles forum-origin
  messages by canonical provenance before using `[FORUM TURN]` or text matching
  as legacy fallbacks. Canonical v2 `utteranceIds` are also reconciled into the
  forum message link for existing as well as newly projected user prompts; this
  preserves whether one Pi prompt came from one forum post or a grouped dispatch.
  Existing forum-local mappings remain authoritative after fork materialization,
  because inherited canonical provenance still names the parent topic's post IDs.
  Deployment admission pauses new cycles and boundedly waits
  for an already-running cycle, so the five-second poll is telemetry rather than
  a source of autodeploy starvation. Robot Dashboard polling is likewise single-flight
  and completion-scheduled: it stops in hidden tabs, refreshes immediately on visibility,
  and never overlaps timer, manual, or action-triggered requests. Forum composes workload
  and retention reads concurrently so either may degrade independently; a cold combined
  response still awaits both calls and does not promise that workload renders first.
- Forum-created, Pi-imported, and hybrid topics share one reconciliation path.
  Forum-origin messages wait for bridge persistence, while external Pi CLI
  continuations project after the settlement/idle gate. Ambiguous bridge-owned
  messages move to `needs_manual_review`; ignored and resolved anomalies remain
  as audit history.
- Agentd's workload and retention GETs are presentation-only immutable DTO caches with in-flight coalescing. Their
  freshness TTLs are roughly 2s for workload and 30s for retention; their maximum stale-serving windows are 10s and two
  minutes respectively. Safety paths—including quiescence/deployment, cancellation, close, retention apply, operator
  resolution, idle reaping, and cleanup—always use fresh scans.
- Admin → Sync Health exposes anomaly counts, global and targeted rescans,
  silent historical backfill, optional backfill+bump, ignore actions, a dry-run
  repair inventory, and an explicit repaired-topic bump endpoint.
- Bootstrap identities are `neon`, `Pi CLI`, `robot`, and `Director`.
- Forum-native handoff is implemented with disposable draft generation and final
  confirmation that creates the destination topic, parented Pi session, lineage
  metadata, edited draft post, and first robot turn.
- Forum-native Duplicate Thread is an admin-only, open-and-idle durable operation distinct from Handoff and Fork.
  Handoff authors and dispatches a new continuation; Fork cuts the branch before a selected earlier user message and
  dispatches an edited replacement. Duplicate instead calls agentd's detached Pi-native
  `SessionManager.createBranchedSession(currentLeaf)` path, equivalent to `runtime.fork(leaf, { position: 'at' })`, and
  creates no opening prompt, model turn, or post dispatch. The accepted snapshot must be the complete, non-divergent
  active projection. The child remains in the same forum/cwd, inherits only robot mode and auto-compaction, and copies
  post authorship/body, threading, follow-up/silent state, remapped grouped-contributor provenance, and independently
  size/SHA-256-verified attachments. Agentd leaves parent bytes and its loaded runtime unchanged, records explicit
  `clone` lineage, and quarantines the child until forum materialization is acknowledged. Clone, fork, compaction, and
  dispatch share mutual source fences. Browser, forum, and agentd each reuse the stable operation ID after an ambiguous
  result or restart; an unprovable child outcome becomes `needs_manual_review`, remains visible, and keeps the source
  fenced rather than risking another child. Forum startup drains due clone and fork materialization before Pi sync and
  post dispatch. The admin API is `GET/POST /api/topics/:topicId/clones` and
  `GET /api/topics/:topicId/clones/:operationId`. The child exposes `Duplicated from parent thread` lineage.
- Forum-native fork is an admin-only, idle-only durable operation. V1 forks in the
  same forum and cwd, from a canonical single-post user boundary selected by stable
  forum post ID (the UI labels it with the forum post number). Opening the selector
  performs a targeted canonical export/reconciliation so existing links self-repair;
  refresh failure is reported as unavailable rather than as an empty candidate list.
  Agentd returns canonical eligible user-entry IDs, the active branch, and its leaf in
  one snapshot, then uses the same classifier again when executing the fork. The forum
  intersects that authority with v2 singleton contributor provenance, an undeleted and
  complete inherited projection, and the V1 inherited-assistant requirement. Grouped
  prompts and the first-user special case remain ineligible. Whether the selected turn
  later completed is intentionally irrelevant: Pi's exact before-user extraction
  discards the selected user entry and the entire suffix. Source idleness, durable
  operation fencing, and the snapshot leaf protect the inherited branch instead. The
  detached manager leaves parent bytes and the loaded parent runtime unchanged. The
  fork dialog selects the child conversation's model and capability-aware reasoning
  level from agentd's current catalog, defaulting to the source topic's effective
  configuration. Those values are part of the durable, idempotent forum operation; a
  requested Default is resolved to the catalog's concrete model at acceptance so later
  configuration changes cannot alter the accepted choice. The values are copied into
  the child's opening dispatch, which is isolated from same-origin grouping so a newer
  post cannot supersede it before agentd applies the configuration through Pi and
  accepts the opening prompt. This persists the selection in canonical session history.
  Unknown models and unsupported reasoning levels are rejected before fork state is
  created, while a model that disappears after acceptance fails visibly in the ordinary
  durable dispatch lifecycle rather than silently falling back. The forum
  copies the inherited active projection and attachments, seeds the child's inherited
  dispatch generation, and queues the edited opening replay only after materialization.
  Copied posts retain their
  `follow_up` and remapped parent topology; the edited opening uses the selected source
  post's remapped parent rather than the chronological projection tail. Attachment custody
  is prestaged to operation-specific paths and verified against recorded size and SHA-256;
  source post/attachment metadata is rechecked immediately before the source fence is
  accepted. Successful finalization atomically relocates prestaged files to durable fork
  attachment storage, while definitive failures remove prestage custody and startup removes
  only bounded, old pre-row orphan directories. Materialization maps inherited canonical
  message IDs to the copied child posts, so sync and dispatch catch-up cannot publish or
  replay inherited history twice. Agentd hides unresolved children from session discovery,
  and forum startup drains due fork recovery before enabling Pi sync and post dispatch. The
  browser persists the client operation ID and request state before submission; after an
  ambiguous HTTP response or reload it queries `GET /api/topics/:topicId/forks` for active/latest
  state and reuses that exact ID only while acceptance itself is unknown. Agentd's
  `fork_manual_recovery` response becomes the durable active forum status
  `needs_manual_review`: it is not failed or retried, the source mutation fence and prestaged
  custody remain in place, and the UI tells an operator that review is required. The
  responsive dialog disables stale values during canonical refresh, uses themed shared
  form controls, and keeps pending operations visibly non-submittable. The admin API is
  `GET /api/topics/:topicId/forks`, `GET /api/topics/:topicId/forks/boundaries`,
  `POST /api/topics/:topicId/forks`, and `GET /api/topics/:topicId/forks/:operationId`.
- `pi_session_links` stores `parent_pi_session_id`, `parent_pi_session_path`,
  `lineage_kind`, and `lineage_source`.
- General topic responses expose only public-safe semantic lineage (`kind` and a
  `parentTopicId` when that parent is visible to the requester). Canonical Pi
  session IDs, JSONL paths, working directories, raw lineage source, and import
  identifiers are returned only by the existing admin-authorized session and
  inspector endpoints.

### Canonical utterances, provenance, and reconciliation

Forum-created, Pi-imported, and hybrid sessions use one reconciliation engine.
Topic tags are taxonomy, not permanent writer ownership: a session can move
between forum, Pi CLI, and an external adapter while retaining one canonical
JSONL history. An utterance is channel-neutral and is identified by its persisted
Pi message ID. One run may persist zero, one, or multiple ordered outward
assistant utterances before the single idle boundary.

Agentd appends `monika.message.provenance` beside canonical messages. Version 1
preserves the forum topic/post identity for older clients. Version 2 also carries
the durable ordered contributor utterance IDs and normalized execution origins.
The live bridge links by canonical IDs; `[FORUM TURN]` envelopes and normalized
body/time matching are legacy-only fallbacks. Provenance custom entries do not
enter model context.

Inbound durable dispatches group only consecutive posts with the same normalized
origin (channel, surface, and scope). The last post supplies model/mode options,
while the complete ordered contributor set is retained in provenance across a
lost-response retry. Different origins never leak into one catch-up envelope.
The forum also persists the normalized origin of the currently active causal turn.
Only an exact origin-key match may use Pi steering; Discord, Matrix, and web work
from any other origin is enqueued as a later follow-up turn. The active origin is
retained across accepted-dispatch retry/restart and is cleared only when canonical
settlement, interruption, or idle reconciliation proves that turn ended. Aborted
HTTP requests, connection resets, agentd 5xx responses, and backend outages are
ambiguous transport outcomes: the durable dispatch remains pending with the same
ID, generation, and ordered contributors at a bounded retry cadence. Definite
application rejection can become terminal; superseded or abandoned work cannot be
resurrected through the manual failed-dispatch retry path. Unresolved Stop Robot
state is reconciled at startup and in batches started about every 30 seconds through
only agentd's canonical cancellation GET. A single-flight pass concurrently checks
at most 20 oldest-attempted records; null/404 rotates a record without changing its
activity. It never opens or loads a conversation, creates a cancellation operation,
consumes results, or dispatches work. Results and failures mutate activity only while
the observed generation and unresolved state remain current, and shutdown joins any
in-flight pass before SQLite closes.
Discord and Matrix adapters can only offer best-effort behavior at their external
API boundary; their forum post, external dedupe reference, and local dispatch are
transactional, but remote acknowledgement or outbound publication is not
canonical settlement.

### Deployment admission and durable dispatch

The authenticated host contract is `POST /api/deploy/admission/acquire` with a
caller-supplied `operationId`, bounded `waitTimeoutMs`, and expiring `leaseMs`,
followed by operation-scoped `POST /api/deploy/admission/cancel`. Acquire enters
`PREPARING` synchronously, closing robot-work admission before it pauses new Pi
sync cycles and waits for an in-flight cycle. It then checks active/queued turns,
non-idle robot state, pending/running forks and clones, compactions, tracked direct agent/model
work, and the global count of current-generation `pending`, `dispatching`, and
retryable `failed` dispatch rows with a non-null `next_attempt_at`. Terminal `failed`
rows without a next attempt, stale-generation, `dispatched`, `superseded`, and
`abandoned` rows are nonblocking. Actionable-dispatch and non-idle-robot blockers
retain their aggregate `code`/`count` and add at most 20 deterministically ordered,
opaque items: dispatch items contain topic, dispatch, session, and status IDs/state;
robot items contain topic/session IDs and activity. Truncation fields report the
cap and omitted count. Titles, bodies, prompts, errors, actors, paths, attachments,
and origin data are excluded. Diagnostic
`GET /api/deploy/quiescence` may still show sync running, but the host script uses
admission rather than treating that one-shot observation as a lock.

A robot-eligible durable-dispatch creation during `PREPARING` wins: it revokes the
operation, resumes sync, and proceeds inside its existing SQLite publication
transaction. Once `ACQUIRED`, the same shared store boundary throws retryable HTTP
503 before a topic/reply/external-adapter transaction can commit. Explicit
`POST /api/posts/:postId/dispatch` clears `silent` and creates or obtains its
outbox row in one transaction, so failure leaves the post silent. Silent posts,
robot-off topics, and non-mention posts in mention mode remain intentional
non-dispatch cases; admission never converts an eligible accepted post into a
silent or missing-dispatch post. HTTP success still means durable dispatch intent,
not synchronous agentd acknowledgement. AgentBridge holds tracked admission around
handoff drafting/linking, send/steer/direct dispatch, canonical fork/clone, and compaction
awaits; Auto Run holds it before Director/model launch through cleanup. Work beginning
in `PREPARING` revokes deployment and proceeds, while work already in flight blocks
acquisition until its idempotent release. Existing fork/clone operation reads and retries remain idempotent, but a new branch operation cannot be initiated while
`ACQUIRED`.

Pi's internal `agent_settled` event means the runtime reached the idle boundary;
it is not a request to aggregate text or publish an unpersisted raw completion.
Agentd emits each persisted outward item individually, then maps settlement to the
wire `turn_completed` event, which can follow zero outward items. The boundary
carries Pi 1.x's `aborted` flag so automation can reject cancellation rather than
mistake it for successful output; canonical items persisted before cancellation
remain projectable. The forum marks activity idle only after this wire boundary,
while live text remains an in-progress trace rather than a post. Pi's accepted
`handled` dispatch disposition means an input extension consumed the request with
no agent run, so the forum advances its durable cursor without manufacturing active
robot state or waiting for a completion event. Agentd's durable dispatch fence also
returns the original disposition on exact deduplicated retries. While another turn
is active, the forum retains a retry's parent context only for a `started`/`queued`
boundary; it discards handled and steer contexts because neither owns a new turn.
Retained identity is cleared by its matching boundary/completion, cancellation,
dead-thread cleanup, or authoritative idle health reconciliation. Older fence
entries without a recorded disposition use the conservative no-retention behavior.
Tool completion events may also carry Pi's recorded `duration_ms`; this is optional
trace metadata, not a settlement clock.

Live SSE and sync call the same deterministic assistant-projection service. The
service applies outbound tamper and default-persona semantics, strips compatibility
markers, normalizes parent/follow-up metadata, and claims the canonical
`(pi_session_id, pi_message_id)` once. `assistant_projections` and
`attachment_handoffs` stage attachment custody before a post is publicly visible.
A durable pending-attachment reservation gives each staged source to exactly one
assistant projection before its handoff can become linked; a competing projection
is retained as `needs_manual_review` with a conflict anomaly. Projection SQLite
`rowid` is the canonical arrival order within a Pi session/topic: a later projection
cannot create its visible post or deliver its completion callback while an earlier
projection is pending, linking, or retryably failed. Recovery drains ready posts and
callbacks in that same order. Terminal `needs_manual_review` projections are a
documented projection gap/anomaly and do not deadlock later canonical items.
Reservations survive handoff lease recovery and finalization crash windows and are
removed with their topic. Stale leases, finalization crash windows, and pending forum
notification delivery resume on startup without one conflicted projection aborting
other recovery. Live-first and sync-first races therefore converge on the same
body, metadata, parent, follow-up badge, attachments, and handoff state. A delayed
result stays at its chronological position in the topic; its “Background follow-up
to #N” link points back to the numbered origin post rather than moving or nesting
the result beside that earlier post.

Session export includes the current leaf and active root-to-leaf IDs. The forum
indexes immutable topology in `pi_entry_index`, records heads in
`pi_session_heads`, and only projects visible messages from the active branch.
Posts that later leave the active branch are preserved and recorded in
`pi_projection_divergences`, leaving room for future branch browsing without
deleting forum history.

External Pi CLI user and assistant messages have no automatic raw-completion
shortcut. They project only after the settlement window and an idle robot prove
the active branch stable. Content heuristics are not used: terse real input is
still conversation. Structural entries, compaction summaries, tool results,
custom state, and non-outward tool-use assistant entries are indexed but not
emitted as separate posts. New external continuations bump the topic once;
high-confidence legacy repairs are silent.

Posts already linked to canonical Pi are excluded from later catch-up envelopes,
preventing imported CLI input from being sent back into the same session. Targeted
forum reopen/dispatch supplies both canonical ID and path, so agentd validates that
single path directly instead of enumerating historical JSONL files. Path containment,
header identity, symlink rejection, and unresolved-fork quarantine fail closed.
An authoritative `404` for a linked session is distinct from timeout, outage, or list
omission: the forum retains the link and does not create a replacement automatically;
accepted or ambiguous history requires manual review.
Admin
Sync Health uses “rescan” for reconciliation, while explicit backfill remains a
separate action. `GET /api/admin/pi-sync/repair-inventory` returns a dry-run list
of unresolved candidates and proposed actions. Historical repairs remain silent;
an admin can intentionally resurface a repaired thread with
`POST /api/admin/pi-sync/topics/:topicId/bump-repaired`.

### Interactive Pi ownership

`config/extensions/00-session-ownership.ts` prevents agentd and an interactive Pi
TUI from independently writing the same canonical session. It hooks Pi's cancellable `session_before_switch` event, so `/resume` claims the
selected existing canonical ID and extension-supplied path before switching.
Initial command-line resumes use a guarded `session_start` fallback. A fresh TUI
whose intended JSONL does not yet exist is only an unmaterialized launcher: startup
makes no agentd request and publishes no lease, status, or warning. The shipped
Pi release's `input` and `user_bash` hooks are fail-closed first-action gates. The first
interactive input or launcher bash must obtain a durable pending reservation bound
to the validated intended ID/path; failure can only retry or exit, never continue
unprotected. Unused launchers can exit or `/resume` without leaving ownership state. Non-TUI runtimes, including agentd
itself, do not claim interactive ownership.

Agentd persists renewable 90-second claimed leases and first-action pending
reservations under the Pi agent directory. Pending records appear in the ownership
list, approximate health count, and authoritative quiescence only after the
launcher is actually used. After Pi materializes JSONL, the extension promotes the
reservation only after agentd validates the exact canonical path, header ID, and
opened inode under the session-operation/fork fence. Restart restores the pending
capability and token index; recovery of a materialized pending session retries
promotion before any ordinary claim and blocks work on failure or uncertainty. Claiming an idle loaded conversation evicts its cached runtime;
claiming an active forum turn requires explicit takeover. Canonical-ID heartbeat
and release are O(1) token-index operations and never scan the session archive;
legacy encoded-path routes first resolve only their exact allowlisted file. The
extension heartbeats every 30 seconds and releases on shutdown. Expiry recovers
after a crashed terminal; established sessions retain the explicit recovery-only
unprotected escape hatch. Agentd rejects forum reopen and message dispatch while
either a lease or pending reservation fences that canonical ID.

Session export also reconciles the loaded manager branch with the append-only
JSONL. If disk is a strict descendant of the cached leaf, export selects the disk
branch and marks it as external advancement. A true sibling divergence keeps the
loaded branch and reports a branch conflict. Before reusing an idle cached
conversation, agentd performs the same check and reloads it when disk advanced.
This is a backstop for continuations that bypass the ownership extension.

## Durable errors and compaction

Execution failures and compactions are projected as forum operational events, not
posts. `topic_operational_events` anchors each event after a real post while keeping
it out of post numbering, search, pagination counts, and Pi catch-up context. The
frontend renders anchored events in a theme-aware inter-post gutter: the gutter
replaces the normal post separator without moving the event into `.vb-post`, and
status tokens provide the error or success tone across light and dark themes. Raw
provider errors follow the trace visibility boundary: authenticated viewers can
expand the diagnostic text, while unauthenticated readers receive only the neutral
event summary. Pi JSONL remains authoritative; sync conservatively reconstructs
historical terminal errors from the active branch and ignores failed attempts that
Pi later recovered through retry or compact-and-retry. A terminal event classified as
`context_overflow` offers **Compact and recover** to admins; text recognition is only
a compatibility fallback for legacy events without structured classification.

A final Pi `length` stop emits a `turn_error` only at settlement, after any visible
partial items. The live event includes the effective `auto_compact` flag. A stop
below the matching model's configured output ceiling (`premature_length`) offers
admins the same recovery action without claiming that context overflow was proven.
Other generation limits (`output_limit`) do not suggest compaction. Historical sync
uses a neutral `length` classification, skips unsettled truncations (including exports
marked `turn_in_progress`), and shares the live topic/assistant-entry dedupe key even
for empty or tool-only responses. Neither service retries tools on its own.

Admins can choose **Compact** beside **Handoff** while a topic is idle. The forum
atomically records a pending compaction request with a client-owned idempotency key
and the latest forum-projected canonical Pi leaf, then returns `202 Accepted` without
waiting on agentd. Agentd remains the authority for the idle gate, expected-leaf
claim, Pi operation, and canonical settlement; the forum only retries and projects
the durable request across the network boundary. The
confirmation modal only remains open until that durable
acceptance; afterward an in-topic status states that the browser may leave. New
web posts, handoffs, robot/Director continuations, topic status/deletion, and
an auto-compaction policy change remain fenced until the durable recovery checkpoint
has been accepted by agentd. Discord/Matrix messages arriving meanwhile commit their
forum post, external deduplication reference, session-message projection, and dispatch
atomically. Those pending posts are excluded from the checkpoint's catch-up context,
then dispatch exactly once behind it. `GET /api/topics/:topicId/compactions` rehydrates
active/latest state after a
reload. Client key generation supports both HTTPS and the standalone HTTP deployment;
it does not require the secure-context-only `crypto.randomUUID()` browser API.

The worker requeues pending and interrupted-running operations on startup. Agentd
rejects busy or stale sessions and invokes Pi's public `AgentSession.compact()` API.
Expected-leaf validation makes both lost HTTP responses and forum restarts retry-safe:
an existing compaction child proves that the operation already happened, so agentd
does not compact twice. Definite agentd 4xx rejections become terminal failures;
network/5xx uncertainty remains a durably pending operation with a persisted retry
time and is retried until canonical evidence resolves it. The forum then completes
the previously interrupted projection instead of manufacturing a failure after an
unknown response or leaving a permanent `running` row.

Automatic compaction is a separate default-off, topic-persistent policy exposed in
new-thread, full-reply, and quick-reply options. Only administrators may change the
shared setting, and an existing topic may change it only while idle with no pending
dispatch. Replies carry the current optimistic setting revision so a stale tab cannot
silently overwrite another change. Existing, imported, and handoff-created topics
start disabled. Other participants receive read-only visibility because compaction
affects their shared canonical context.

The forum sends the desired policy when it creates, opens, or recreates an agentd
conversation. Ordinary dispatches omit `auto_compact`; a reply carries the field only
when it explicitly changes the topic policy, and that intent is retained on its durable
dispatch row for retry and grouping boundaries. After SDK resource initialization,
agentd pins the explicit boolean on the conversation's own SettingsManager via
`getCompactionEnabled()`, which Pi also consults for model-specific compaction
settings. Reloads rebuild the underlying settings snapshot, so a one-time
`applyOverrides()` is insufficient. Cached opens and prompt configuration share
the same idle gate for changes; omitted policy preserves the current setting.
Agentd must not call
Pi's `AgentSession.setAutoCompactionEnabled()`, whose settings-manager setter persists
the shared global setting. Consequently unrelated parent sessions and direct Pi CLI use
remain governed by the global default, which stays disabled.

When enabled, Pi owns threshold detection and overflow recovery. Threshold compaction
summarizes older context near the model limit, including between completed tool
execution and the next assistant request within the same run. Neither a tool result
nor `compaction_end` ends the forum response. On the first context-overflow failure,
Pi compacts and retries the original request inside the same forum response; agentd
still commits only when it observes Pi's internal `agent_settled`. Automatic
compactions create idempotent
maintenance operational events keyed by the canonical Pi compaction entry, refresh
the context meter, and never create recovery-checkpoint posts. Summary text remains
only in canonical Pi JSONL and is not copied into forum SQLite. Automatic failures are
visible as failed maintenance events; terminal overflow still follows the ordinary
turn-error path.

After successful manual compaction, the forum atomically creates a user-attributed automated
recovery-checkpoint post and queues it through the normal durable post dispatcher.
Operation success therefore means **Pi compacted and the checkpoint was queued**; the
checkpoint assistant turn has its own ordinary dispatch/live-trace lifecycle. The
default prompt asks the assistant to restate goals, completed work, current work,
remaining steps, blockers, and possibly lost details without doing further work. If
compaction fails, the forum records a durable failure event and creates no recovery
post. If later dispatch fails, the existing post-dispatch retry path retries only the
checkpoint turn; it never repeats compaction. After automatic retries are exhausted, a current-generation `failed` checkpoint exposes
**Retry recovery checkpoint**, which idempotently resets only that durable dispatch. A lost
retry response can be repeated without creating another checkpoint or repeating compaction.
`superseded` and `abandoned` checkpoints are safe cancellation outcomes: they are never
resurrected, do not expose a retry control, and release the topic fence so later canonical
work can proceed.

Forum endpoints (admin only except operational-event visibility):

- `GET /api/topics/:topicId/clones` (active/latest state for reload reconciliation)
- `POST /api/topics/:topicId/clones` (`202 Accepted`, durable and idempotent)
- `GET /api/topics/:topicId/clones/:operationId`
- `GET /api/topics/:topicId/forks` (active/latest state for reload reconciliation)
- `GET /api/topics/:topicId/forks/boundaries`
- `POST /api/topics/:topicId/forks` (`202 Accepted`, durable and idempotent)
- `GET /api/topics/:topicId/forks/:operationId`
- `GET /api/topics/:topicId/operational-events`
- `GET /api/topics/:topicId/compactions`
- `POST /api/topics/:topicId/compactions` (`202 Accepted`, including idempotent repeats)
- `GET /api/topics/:topicId/compactions/:operationId`
- `POST /api/topics/:topicId/compactions/:operationId/retry-checkpoint`

## Pi session taxonomy configuration

The historical importer and background Pi sync use the same configurable taxonomy
classifier. The classifier decides where imported Pi sessions are filed in the
forum and what cwd should be assigned when it creates a new imported forum.

Configuration is optional. If `MONIKA_PI_SESSION_TAXONOMY_CONFIG` is unset, the
forum uses a generic standalone default: `General`, `System / ...`, and
`Monika Runtime` for `/workspace/monika` or matching home-keyword sessions.

To customize routing, copy the example to an ignored runtime path:

```bash
cp docs/examples/forum-taxonomy.example.json runtime/forum/taxonomy.local.json
```

Then set this through the host shell, ignored root `.env`, or ignored
`compose.yaml` so Compose can interpolate it:

```bash
MONIKA_PI_SESSION_TAXONOMY_CONFIG=/forum/taxonomy.local.json
```

Cwd values must be paths visible inside the Monika/agentd container, not merely
host paths. With the default deployment this means `/workspace/...`, `/app/.pi/...`,
`/forum/...`, `/tmp`, or `/data` depending on the use case.

If `MONIKA_PI_SESSION_TAXONOMY_CONFIG` is set and the file is missing or invalid,
forum startup/sync should fail loudly rather than silently falling back to unsafe
defaults.

## Deployment

Complete runtime setup lives in [Standalone deployment](deployment.md).
Forum-specific authentication and migration remain in the
[forum deployment guide](../services/forum/docs/DEPLOYMENT.md).

Forum shutdown has two ordered phases. Fastify `preClose` synchronously fences new producer work, stops housekeeping schedules, rejects late SSE registration, and ends the topic-state, notification, and chat streams so they cannot block HTTP drain. Finite requests continue draining normally. Only after that drain does `onClose` join durable in-flight producers, Pi sync, maintenance, cancellation/projection cleanup, and then close Redis and SQLite. The 60-second watchdog is a hard fail-closed deadline: it logs an emergency, calls `closeAllConnections()`, and exits nonzero immediately in that callback. Fastify can enter `onClose` while an untracked finite HTTP handler is still pending after forced transport closure, so this path neither tears down SQLite nor claims durable cleanup success. This does not replace deploy admission or the Compose 10-minute stop grace.

## Current caveats

- The forum runtime image contains only the server's production dependency deployment
  and declares the non-root `codex` user (UID/GID 1001). When the image runs without
  a user override, its persistent data and upload mounts must be writable by that user.
  The standalone Compose deployment deliberately overrides the image user with root to
  tolerate host-owned bind mounts; this is a known trusted-deployment compromise, not
  a property of the image itself. `tsx` remains an explicit production dependency
  because the server starts from TypeScript source.
- Explicit checkpoint memory save without closing is not implemented. Use close
  for a safe stateful-memory save path, because close emits Pi `session_shutdown`.
  Close returns `409 active_subagent_runs` while background work still owns the
  parent conversation.
- Forum model selection/thinking level is mapped onto Pi `setModel()` /
  `setThinkingLevel()` using Pi model IDs directly.
- A context meter is available in the reply UI using the best Pi-provided usage
  data. Context is a typed snapshot with an independent lifecycle: the initial
  topic state provides it, `context_updated` refreshes it after model selection,
  measured turn usage, and successful compaction, and unrelated live activity or
  transient refresh failures retain the last known value. Loaded-runtime
  estimates are preferred over older historical usage and are visibly marked as
  not exact current context.

## Do not lose these design decisions

- Pi JSONL sessions remain canonical for agent conversation state.
- Forum SQLite is a projection/metadata layer for conversations and may own explicitly private, non-conversation account state.
- One forum topic should map to one Pi session; private Notepad entries are not topics.
- Historical import and ongoing sync include canonical user-facing sessions, but
  omit disposable pi-subagents child sessions by explicit agentd kind or dedicated
  child-root path. This applies equally to fresh and fork-context children.
  Curated cwd mappings and system forums prevent other internal sessions from
  making project forums noisy.
- Sleep forks and historical custom-delegate/fork sessions are imported into
  system areas. `System / Delegates` and its focused-task marker describe legacy
  compatibility, not the current pi-subagents child path. Handoff and sleep
  lineage remain represented by canonical `monika.lineage` JSONL entries.
- Forum never talks directly to memstore and never invents memory origins. Memory
  dedupe must use canonical Pi session path/id.

## Forum component features

Message Templates, private drafts, and the private Notepad are documented in the
[forum README](../services/forum/README.md). Homepage freshness and component
provenance live in
[Monika-specific forum behavior](../services/forum/docs/MONIKA_BEHAVIOR.md), while
trace presentation and checkpoints live in
[Live trace architecture](../services/forum/docs/LIVE_TRACE.md).

## Forum attachments and artifacts

Attachment support is implemented as a hybrid reference model rather than treating
Pi JSONL as a blob store:

- Browser downloads retain opaque attachment IDs, but each ID is now a logical post association to a canonical file and immutable blob. Authorization is the union of active grants: owner access, standalone private/members/public policy, or any currently visible associated post. Forum visibility changes and topic moves therefore take effect immediately without copying an access scalar.
- Human-authored uploads are deduplicated by SHA-256 only within that owner's account. Standalone entries and each post association retain their own filename/MIME metadata. Robot, TTS, pending-agent, and ambiguous system artifacts remain system-custodied and are excluded from a human User Files library.
- Detaching an attachment keeps safe association metadata so the post renders `Attachment deleted: <filename>`. Soft post deletion detaches its associations. Blob garbage collection is idempotent and unlinks bytes only after no standalone custody or active post association remains.
- The legacy `/api/robot-attachments?path=...` filesystem-path proxy and
  `[[attach:path]]` renderer have been retired. Never authorize an arbitrary
  output path using an independently supplied topic ID.
- Forum uploads remain in forum-owned upload storage. Uploads are streamed through confined staging paths while hashing; committed blob metadata records `ready`, `gc_pending`, or `missing` lifecycle state. A durable path-deletion queue covers pending objects removed by expiry or topic deletion, and startup/minute reconciliation resumes legacy hashing, orphan staging cleanup, and idempotent byte collection after failures.
- `/files` is the cursor-paginated owner library. It defaults to standalone entries, with All and Post attachments filters. New standalone files default to private/one-month retention; the Notepad duration presets are reused. Expiration removes standalone custody but never an active post association. Migrated standalone entries are private and never-expiring.
- When dispatching a post to agentd, the forum sends internal attachment
  descriptors alongside the normal text envelope. Raw paths are not exposed to
  browser clients.
- agentd only reads attachment files from allowlisted upload roots
  (`MONIKA_AGENTD_ATTACHMENT_ALLOWED_ROOTS`, default `/forum/uploads`).
- agentd appends `customType: "monika.forum.attachment"` entries to the canonical
  Pi JSONL session recording attachment metadata, hash, storage reference, and
  presentation mode.
- Small supported images are passed to Pi as image input when the active model
  supports images and the file is below `MONIKA_AGENTD_ATTACHMENT_IMAGE_INLINE_MAX_BYTES`.
- Small UTF-8 text-like files below `MONIKA_AGENTD_ATTACHMENT_TEXT_EXTRACT_MAX_BYTES`
  are inserted into the prompt as bounded phpBB-style attachment blocks.
- Larger or binary attachments are represented as metadata-only attachment blocks.

Structured attachment references are the primary outbound contract:

- Pi extension `forum-attachments.ts` registers
  `forum_upload_attachment(path, filename?, mimeType?)`. Its shared helper first
  resolves the topic from the canonical provenance attached to the latest user
  message, retaining `.codex-forum/requester.json` only as the legacy fallback
  for this explicit upload tool. It uploads bytes to the authenticated internal
  pending endpoint and appends a versioned `monika.forum.attachment.ref` custom
  entry containing `pendingAttachmentId`, topic, filename, MIME type, size,
  SHA-256, and expiry. Pi's custom-entry append result supplies the durable entry
  ID used as `refEntryId`; it is not invented independently by the extension.
- `generate_image` uses the same pending-upload/ref helper automatically, but
  publishes only when the latest canonical user message has matching forum
  provenance; it never trusts the mutable requester fallback. Validated output is
  first saved locally and recorded as `monika.image.generated`. The attachment
  ref is appended before the tool returns, so agentd can bind it to the following
  outward assistant message. `monika.image.publication` records success or a
  sanitized failure. A failed publication can be retried by generation ID from
  the saved, digest-verified bytes without repeating image generation. CLI-origin
  turns have no matching forum provenance and keep the local output only.
- Agentd binds structured refs to the next canonical outward assistant provenance.
  Live and sync feed those refs into the same durable handoff service. Structured
  and legacy references to the same `pendingAttachmentId` are deduplicated before
  custody, so one storage file cannot create duplicate attachment rows.
- Forum route `POST /api/agent/topics/:topicId/pending-attachments` requires the
  shared internal token and stores a hash-bound, expiring pending object. A post
  becomes visible only after all handoffs validate topic, expiry, size, SHA-256,
  and source custody and link the resulting attachment rows.

Standalone `[forum-attachment id="..."]` and `[artifact path="..."]` lines remain
legacy compatibility inputs outside fenced code blocks; they are never the primary
identity. The latter may call agentd `POST /v1/artifacts/resolve`, which is bounded
by allowed roots and maximum bytes. Agentd opens the final file with `O_NOFOLLOW`,
validates the opened descriptor's inode and canonical containment, and reads from
that descriptor so symlink and pathname-swap races fail closed. The deterministic
projection path removes compatibility markers from the visible body in both live
and sync recovery.
