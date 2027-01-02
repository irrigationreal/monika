# Canonical topic Trace architecture

This document owns the forum's live and persisted reasoning/tool projection. The cross-service Pi/session contract lives
in [`../../../docs/forum.md`](../../../docs/forum.md).

## Product surface

This document covers the admin-only topic **Trace**. Temporary [Monika Chat](../../../docs/forum.md#temporary-monika-chat) reuses the viewer for a separate bounded admin tool snapshot, not the topic trace model or its full history.

- During an active response, the draft-post position shows admins the latest three chronological reasoning/tool cards
  from that response and a spinning activity indicator beside the current state once cards are available. Before the
  first card, only the existing “Starting response…” spinner is shown. **Open Trace** opens the complete session trace
  newest-first by default and offers a temporary oldest-first view; **Stop Robot** uses the shared destructive-action
  confirmation.
- Guests and authenticated non-admins see only a neutral “Response in progress…” placeholder.
- Completed posts contain conversation content only. There is no per-post Trace History.
- Trace remains available while idle from Admin Tools.
- Trace, Session Diagnostics, and Auto-Director share one fixed, non-modal Admin Workspace. Session Diagnostics combines
  robot activity/context controls with canonical session metadata, and the solid themed workspace stays beneath a docked
  Quick Reply so steering remains usable.

`TopicTraceViewer.vue` is the canonical renderer for both preview and workspace modes. Preview mode only selects the
active response's three-card tail and always presents those cards chronologically. The complete workspace applies its
selected display direction without changing the canonical chronological trace model or maintaining a second card
implementation.

## Authorization boundary

Topic visibility and trace visibility are separate policies. `GET /topics/:topicId/state`, its SSE stream, and
`GET /topics/:topicId/trace` enforce trace authorization server-side.

Only admins receive plans, reasoning, tool calls, commands, paths, live assistant drafts, raw error details,
usage/context, and stream diagnostics. Every non-admin—including an authenticated member—receives a minimal busy/idle
state and stripped completion/reset signals sufficient to show and dismiss the neutral placeholder.

The dedicated admin trace endpoint returns complete persisted plans and tool runs without querying or transporting
session messages. The legacy session inspector endpoint remains available for API compatibility but no longer drives the
topic UI.

## Event flow

```text
Pi SDK events → agentd → echsBridge → forum StreamBus → browser
```

Important browser events:

| Event               | Purpose                                                        |
| ------------------- | -------------------------------------------------------------- |
| `state`             | Robot snapshot, active trace scope, current plan, recent tools |
| `reasoning_delta`   | Buffered live reasoning text                                   |
| `tool_started`      | Per-tool ordering boundary                                     |
| `assistant_reset`   | New dispatch or interruption boundary                          |
| `assistant_message` | One canonical outward item has been projected                  |

`assistant_message` is not the idle or live-trace reset boundary. One settled agent loop may project several outward
items. The later `state` emitted from wire `turn_completed` determines idle state. Its optional `aborted` flag is a
cancellation outcome for automation, not a successful empty response; persisted canonical items that precede the
boundary remain valid.

Topic navigation is an ownership boundary for browser state. The shared forum store clears the previous topic's posts,
robot state, context, trace, attachments, and enrichment before fetching the destination record, leaving a neutral
“Loading topic…” shell until that record is selected. Pagination is different: the route and `TopicView` own the
requested page, so projection cleanup must not replace `?page=N` with page 1 while destination hydration is pending.
Once canonical posts load, the view bounds plain page links against the destination's real page count and canonicalizes
an obsolete or malformed query. Numeric post anchors and `postId` links retain their own page-resolution paths. Each
topic selection and EventSource has a monotonic generation; topic-hydration completions, stream callbacks, reconnect
timers, and assistant-message reloads commit only while both their captured topic and generation remain current.
Robot-state hydration also captures the live-state revision, so an HTTP snapshot cannot overwrite a newer event from the
active stream. Reconnect waits for the replacement subscription's open boundary before starting reconciliation
hydration; replacement events invalidate that older snapshot. Closing an EventSource is not treated as sufficient
cancellation because an event may already be queued by the browser. This transition is local and does not add another
hydration request or stream—the destination uses the same request sequence as ordinary topic selection.

## Append-only live ordering

The browser maintains frozen committed segments plus a live reasoning tail:

```typescript
type TraceSegment = { kind: 'reasoning'; text: string } | { kind: 'tool'; toolRunId: string };
```

Reasoning deltas are buffered through `requestAnimationFrame`. When `tool_started` arrives synchronously,
`flushPendingDeltas()` must run before committing the current reasoning and tool boundary. Once committed, a segment
never moves; new work is appended.

`recentToolRuns` is a batched state snapshot, not an incremental event stream. Never infer tool ordering by diffing it.
Tool segment order comes from `tool_started`; snapshot tools supply the card data.

The admin state payload carries `activeTrace` once the bridge has observed the agent's `turn_started` boundary. Its turn
ID and bounded tool-start list identify the live response independently of a reasoning plan or triggering post. Tool
starts are keyed by the projected row ID and include their reasoning offsets. HTTP hydration also supplies accumulated
live reasoning so refresh and reconnect can reconstruct from the matching recent tool rows. SSE state snapshots carry
the scope, not another copy of the reasoning stream. If the bridge cannot identify the turn or a tool's ownership, the
preview does not guess from topic-wide history. A durable stopped state freezes the local trace even if the browser
missed the interruption event.

## Persisted trace

The bridge stores:

- complete plan reasoning;
- character-offset reasoning checkpoints at tool starts;
- complete session tool rows with bounded/redacted summaries;
- optional canonical call IDs, parent-call IDs, and metadata-only nested-call summaries.

Nested child calls remain ordinary chronological tool rows. Their `parentCallId` only adds an indented “Nested call in
script” relationship in the renderer; a parent summary never creates synthetic rows, so a later summary refresh cannot
duplicate children. Parent `nestedCalls` records contain only call ID, tool name, status, optional duration, and a
`complete` flag. Incomplete summaries are labeled explicitly, including locally capped or invalid records. The count and
incomplete indicator stay compact; expand a parent tool to inspect its per-call summary. Arguments and result bodies
from nested calls are neither stored in this metadata nor reconstructed by the browser. A metadata-only final refresh
with a null partial result updates the nested record without erasing the parent tool's separately persisted output
summary. Admin-only incremental `tool_run` DTOs retain live rows and final parent metadata after they age out of the
20-row `recentToolRuns` snapshot. The client cache is scoped to the current dispatch/topic and populated only by the
current stream generation. Reconnect reconciliation preserves existing live data for the same active session and turn.
The preview can fill missing tool cards from the scoped snapshot without replacing streamed reasoning or reordering
committed cards. Older rows outside the live snapshot remain available in the complete Trace. New-turn, topic and
settlement boundaries clear the live cache; opening the complete Trace is not required to populate the preview.

`buildPersistedTraceItems()` splits reasoning at checkpoints and interleaves tools deterministically. Nullable
checkpoints are expected for old or imported sessions; fallback rendering places parsed reasoning before chronologically
ordered tools.

The canonical trace model remains chronological within each response. The full workspace defaults to a globally
newest-first display: newest response first and newest card first within each response. Its **Order** control can
reverse both levels to oldest-first for the lifetime of the open Trace view. The direction is deliberately not
persisted, so closing and reopening Trace or navigating to another topic restores the operational newest-first default.

The active preview is independent of that temporary workspace direction. It takes only the final three cards from the
active turn, presents them chronologically, and never fills empty slots with stale cards from an earlier turn (even a
retry of the same post). The first card can be a tool, whether or not reasoning is ever shown. The “Starting response…”
spinner is the only spinner before cards exist. When the first trace card replaces that state, the header spinner takes
over and remains mounted for the rest of the active preview.

## Reasoning and tool presentation

Reasoning is visible by default in the full workspace. Its preference is stored under
`codex-forum:trace:show-reasoning`, with a fallback read of the former Tool Usage preference key. The active preview
always includes reasoning because it must remain informative before the first tool starts.

Reasoning detail is sanitized Markdown. `parseReasoningSteps()` recognizes bold headings only at line starts; inline
bold text is not a step boundary.

Tool output remains a bounded, redacted summary. The browser cannot expand beyond what the bridge persisted. Formatting
branches use normalized tool kinds rather than raw, inconsistently cased tool names.

## Admin Workspace behavior

The workspace is fixed and independently scrollable, but deliberately not a modal: Quick Reply/Steer remains interactive
above it. Opening moves focus to the workspace; Escape or Close dismisses it and returns focus to the launcher. Its
bottom inset tracks expanded and collapsed dock heights through `--quick-reply-dock-height`.

Stop Robot remains a two-step destructive operation. Every Stop entry point invokes the existing `requestStopRobot()`
confirmation and never interrupts directly.

## Invariants to preserve

1. Admin enrichment never blocks base topic selection, Quick Reply readiness, or SSE startup.
2. Non-admin state and SSE payloads contain no trace details.
3. Preview capping never truncates source state or persisted history.
4. Interruption preserves buffered reasoning before clearing drafts; delayed projection completion and hydration cannot
   erase the newer frozen boundary.
5. Idle state cannot retain a live current plan.
6. Completion reloads cannot resurrect stale trace state.
7. Topic navigation clears the outgoing projection before destination hydration, and stale HTTP/SSE generations cannot
   mutate a later selection—even after navigating away and back to the same topic ID. Projection cleanup does not reset
   route-owned pagination; the requested destination page remains stable while slower hydration and admin enrichment
   finish.
8. Equal tool timestamps use deterministic storage ordering.
9. One renderer and one canonical chronological ordering model serve preview and complete Trace; workspace direction is
   an immutable presentation projection only.
10. Nested summaries enrich existing call-ID-keyed rows only; they never synthesize tools or carry nested arguments or
    results.

## Tests

Coverage belongs in:

- `packages/server/src/routes/robotRoutes.access.test.ts` for admin/non-admin state and trace projection access;
- `apps/codex-forum/src/lib/unifiedTrace.test.ts` for live/persisted ordering and checkpoint fallback;
- `apps/codex-forum/src/views/TopicView.traceWorkspace.test.ts` for canonical surface and dead-implementation removal;
- `apps/codex-forum/src/views/TopicView.quickReplyDock.test.ts` for non-blocking admin enrichment;
- `apps/codex-forum/src/composables/useForumState.topic-selection.test.ts` and
  `useForumState.topic-stream-isolation.test.ts` for projection cleanup, route-owned pagination, request-generation, and
  EventSource isolation;
- `apps/codex-forum/e2e/forum-discovery.spec.ts` for forum-list page links remaining active while topic state hydration
  is delayed;
- Robot UI Playwright coverage for tool-only streams and reloads, mobile containment, fixed chronological preview
  ordering, temporary workspace direction, workspace tabs, focus, and confirmed Stop behavior.
