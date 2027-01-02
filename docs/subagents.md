# Subagents and delegated work

Monika uses a reviewed, pinned `pi-subagents` package as a workforce engine while
keeping narrative continuity and durable memory under the parent session's
control. Delegation is not automatic multiplication of identity: most children
are disposable specialists whose work contributes evidence without becoming a
new lived Monika experience.

This document owns the cross-cutting subagent model. Exact profile configuration
lives in [`config/agents/`](../config/agents/), package pins and patches live in
the installer and [`config/pi-subagents-0.89.1.patch`](../config/pi-subagents-0.89.1.patch).
The 0.89.1 migration inventory and validation matrix are documented in
[`pi-subagents-migration-0.89.1.md`](pi-subagents-migration-0.89.1.md). The prior
0.37.2 patch remains in the repository as rollback history.
SSH transport details live in [`config/extensions/SSH.md`](../config/extensions/SSH.md),
and deployment repair procedures live in [`redeployment.md`](redeployment.md).

## Model defaults

The nine Monika profiles pin their own models independently of the parent.
Changing the topic model does not change these pins. An explicit launch model
can override them.

| Profiles | Codex model | Thinking |
| --- | --- | --- |
| scout | `gpt-6.1-terra` | low |
| researcher, context-builder | `gpt-6.1-terra` | medium |
| planner, worker | `gpt-6.1-sol` | high |
| reviewer, ui-ux-reviewer, oracle, monika-delegate | `gpt-6.3-astra` | high |

Both child context extensions request compaction at turn end when reported
context use reaches 75%. They rearm below that threshold or on error. This is
independent of the Forum topic toggle and Pi's global auto-compaction setting;
it does not configure unrelated built-in agents or external CLIs. When exact
wording matters after compaction, reread the source rather than quoting a summary.

## Discretionary delegation

Monika may initiate useful work such as independent review or a bounded fix
without a separate request. Delegation is optional by default; projects may require review. Explicit user and project
restrictions take precedence: “do this yourself” means no children for that
request, including reviewers. The parent remains responsible for acceptance.

This deliberately differs from upstream 0.89.1's request-only guidance. Patch
that guidance at its source rather than adding a competing instruction to
`config/extensions/subagent-guidance.js`, which covers role selection and
execution. This is model guidance, not a runtime enforcement mechanism. It
changes no tool access, child permissions, isolation or approval requirements.

On upgrades, check the active tool (including custom descriptions), lazy
activation loader, skill and reference guides together. Preserve both discretion
and opt-outs in all modes. The installer runs the patched guidance and activation
tests; the runtime smoke test checks the installed policy independently.

### Independent UI/UX review

`ui-ux-reviewer` evaluates product fit and rendered interactions, while `reviewer`
checks general correctness. Use fresh context and supply the user goal, routes,
roles, diff, local conventions and a synthetic fixture or sanitized evidence.
The specialist uses `read` for screenshots and `bash` for isolated browser CLI
or project Playwright checks; it does not need ambient extensions. Read-only is
a role constraint, not a shell sandbox. The parent owns fixes and acceptance.
The [forum review policy](../services/forum/docs/UI_UX_REVIEW.md) applies to
substantive forum UX changes; other applications supply their own standards.
This is project guidance, not automatic delegation or a CI gate.

## Roles and identity boundary

Configured profiles include scouts, researchers, context builders, planners,
general and UI/UX reviewers, oracles, and workers. These roles receive bounded tools and only the
context their task requires.

Disposable specialists:

- receive project instructions and turn-routed topic addenda;
- do not receive autobiographical memory or the complete Monika persona;
- cannot mutate observations or invoke sleep;
- are omitted from forum session projection and memstore ingestion;
- return useful results to the canonical parent session.

`monika-delegate` is the explicit identity-bearing profile. It receives the stable
SOUL, STYLE, and REGISTER persona files, routed topic addenda, and bounded read-only
recall. It is appropriate when voice, taste, values, creative judgment, relational
context, or authored synthesis materially shapes the result.

Even an identity-bearing delegate is not an independent memory authority. The
parent decides what it endorses, how the result enters canonical history, and what
becomes a durable observation. Provenance comes before narrative compression.

## Execution shapes

The parent may choose:

- one specialist for a result needed immediately (foreground in standalone Pi,
  an awaited async run under agentd);
- parallel read-only specialists for independent evidence or review;
- a chain when one stage has an explicit output contract consumed by the next;
- bounded dynamic fanout when the work breadth is not known in advance;
- persistent asynchronous work when the parent can continue safely without the
  result. Artifacts survive restart; live wake authority does not.

Parallel writers must not mutate the same worktree. Use one writer in the active
worktree or deliberate isolated worktrees.

Workflow scripts are the default orchestration surface: use `runs.run` for a
child, `Promise.all` for independent work, and ordinary conditionals for branching.
`bg_wait` claims awaited background results. Historical `subagent_wait` transcript
records remain readable; it is not the preferred current declaration. Workflow
children are internal evidence owned by their workflow root and are never claimed
independently by `bg_wait`; the root publishes the single exact awaited result.
The image pins
`extensions/subagent/config.json`'s `toolActivation` to `eager`, so parent sessions expose the native
`subagent`, `bg_wait`, and supervisor tools from startup and retain them when the
model changes. This is deliberate: Claude compatibility aliases active tools, but
must not be the authority that decides whether delegation is available. The image-owned
`extensions/subagent/config.json` separately disables automatic resume and scheduling
without disabling workflow scripts.

## Context and memory lifecycle

Child sessions live below `/app/.pi/agent/sessions/subagent/`, separate from
canonical user-facing sessions and sleep forks. Fresh and fork-context children
use per-run directories.

The deployment sets `subagents.defaultExtensions` to an empty list. Each profile
opts into its context seam and direct capabilities explicitly:

- specialist children receive topic-guided project context without persona or
  memory access;
- `monika-delegate` receives stable persona plus bounded read-only recall;
- no child receives memory mutation, observation lifecycle, automatic session
  ingestion, or sleep tools.

This is a lifecycle and capability boundary, not an operating-system sandbox.
Shell-capable children retain the runtime user's filesystem permissions and must
not circumvent it.

Useful child results return through the canonical parent transcript. This lets the
parent integrate evidence deliberately and allows normal parent-session memory
processing to preserve the result with honest attribution.

## Durable asynchronous lifecycle

Temporary chats use the same durable launch gate without inventing forum IDs.
Agentd binds a temporary origin to the canonical session header, JSONL path,
run directory and an active Pi response turn. The package verifies the persisted
mapping before starting a runner or workflow. Awaited and follow-up settlement
checks the pre-adoption session path against the artifacts. Promotion cannot
move the file with outstanding work. Forum origins still require turn, topic
and post. For path-bound Forum results the canonical run mapping must bind
the exact JSONL path to that session UUID, run key and directory. A synchronous gate refusal records an instance-bound not-started
status with no effects or delivery; missing or inconsistent evidence is not
proof that a child never started.

Forum-originated delegation is forced through agentd/package-owned persistent
asynchronous lifecycle tracking at every nesting depth. Pi sessions and supervision stay local even when
a child routes coding tools to a named SSH target.

Before spawn, the package records durable launch and process identity. Lifecycle,
result, and recovery artifacts live below `/data/pi-subagents/`; operator delivery
custody and audits live below `/data/pi-subagent-operator-state/`.

Agentd continuously reconciles this ledger. Execution ownership and result delivery
are distinct:

- **active** work owns a process and blocks safe shutdown;
- **uncertain** work lacks trustworthy terminal proof and fails closed;
- **terminal with delivery pending** no longer owns a process but still needs
  canonical continuation or operator review;
- **remote effects unknown** does not imply a live process, but blocks safe
  deployment and replay until investigated.

A process-terminal record, runtime instance identity, PID start identity, and
container epoch distinguish surviving, interrupted, and destroyed runners across
agentd restart or container replacement. Optional project artifacts are never
supervisor authority.

## Delivery disposition, claims, and settlement

Agentd forces asynchronous execution even for `async: false`. Its tool
instructions and launch receipts describe **delivery** separately. Standalone
Pi's native wake and headless auto-drain do not apply under agentd. Host sessions
use current declarations instead of pinning stale guidance across upgrades.

- `awaited` (default): do independent work, then call blocking `bg_wait({ id })`
  on each required top-level run and synthesize the result before concluding.
  A workflow owns its children. Neither a status check nor a progress reply
  claims a result. A normal model stop with unclaimed, confirmed launches
  triggers up to two hidden `turn_end` reminders in that same execution. If the
  model still stops, agentd reports a turn error and retains the evidence. This
  guard yields to queued input, supervisor decisions, cancellation and Pi's
  own error/retry handling. It does not evaluate prose or rerun tasks.
- `follow_up`: deliberately detach work. Agentd checks terminal evidence,
  including the workflow child ledger, before admitting a hidden `subagent-notify`
  message to the live parent. It reads bounded evidence from the exact result
  rather than trusting event content. User work takes priority. The continuation
  uses the normal session mutation gate, ownership and branch checks, waits for
  idle, and respects cancellation and deployment drain. Ambiguous delivery,
  unknown effects and missing evidence leave results retained, not replayed.
- `silent`: retain the result without waking the parent. Fabricated follow-up
  provenance cannot settle it.

A live completion is admitted at most once. Reopening a still-loaded parent can
resume pending live delivery. Loading a historical session does not reauthorize
work: after eviction or restart, reconcile existing proofs and review unproven
results explicitly. A user may have integrated the result manually in the meantime.

A **claim** transfers the exact identity-bound result into parent custody for
synthesis. It does not prove public delivery. **Settlement** happens later, only
when canonical Pi provenance binds the exact run/claim to a persisted outward
assistant item (or the disposition's explicit non-public terminal rule). Result
bytes and claim sidecars remain retained when any identity, digest, ordering, or
visibility link is missing.

Agentd records origin and disposition in the canonical parent JSONL. An agentd-owned
`follow_up` continuation is item-adjacent, attributed as `subagent-completion`,
and projected beneath its originating forum post when available. Earlier ordinary
assistant siblings remain ordinary. Grouped notifications may carry several run
origins on one continuation without collapsing distinct canonical messages.

If agentd crashes after persisting the assistant continuation but before removing
the result file, the next **explicit** session open can prove settlement without
waking the model or creating a duplicate post. Passive startup only inventories
pending work. The forum exposes a follow-up badge and parent link so delayed
background output is visibly distinct from the original response.

Nested runs use scoped run keys and per-run result/custody paths. A child with the
same raw run ID in another scope cannot satisfy, delete, or overwrite its sibling's
claim. Custody rename/recovery is identity- and digest-bound and preserves a newer
source generation if a path is swapped concurrently. Unproven legacy results stay
pending; compatibility artifacts never gain authority because their text looks
plausible.

## Additive pi-subagents compatibility slice

Agentd includes a bounded compatibility adapter for reviewed `pi-subagents`
0.89.1 artifact shapes while production remains pinned to patched 0.37.2. The
adapter recognizes persisted workflow status (`workflowChildren.inventoryComplete`,
terminal `workflowState`, `endedAt`, classified `steps`, and `workflowGraph` host
nodes) plus canonical child lifecycle records; it does not consume the
`run-status.ts`-only terminal-proof projection or a workflow-proof sidecar.
Modern notice `details.runs` rows are resolved by raw `runId` and `asyncDir`, with
the scoped key derived from the canonical lifecycle path. Relaunch metadata is
skipped only in package-owned launch folders; malformed records and ledger
symlinks fail closed. It does not activate the newer package, change the
production pin, or treat a workflow coordinator PID as proof that its children
exited. Every active, uncertain, or effects-unknown child remains independently
blocking; a failed-before-runner step is nonblocking only with its recorded
error and no startup artifact.

Workflow launch records carry a distinct `workflowHostOwner` PID/start-ticks and
runtime identity. Agentd validates that record to detect owner death and never
invents an owner PID; a missing owner remains unknown. Runtime RPC controller
`Stop` integration is still outside this slice; cancellation continues through
agentd's existing durable markers and public V1 stop request.

## Stop, drain, and restart

Forum **Stop Robot** first fences the topic's durable dispatch generation, then
asks agentd to cancel work by canonical Pi session. Agentd can address a loaded or
unloaded parent, aborts the parent when necessary, writes scoped child controls,
and rescans nested work to a bounded fixed point.

The result remains typed as:

- `stopping` — cancellation accepted but not yet proven complete;
- `stopped` — local termination and cancellation barrier proven;
- `uncertain` — parent or child state cannot yet be proven.

Forum retries unresolved `stopping`/`uncertain` state at startup and on a
single-flight loop that starts a batch roughly every 30 seconds using only the
canonical cancellation GET. Each pass checks at most 20 oldest-attempted records
concurrently; null/404 rotates a record without changing its activity. This passive
pass cannot load/open a conversation, create another cancellation, consume results,
or wake work. Results and failures apply only while the observed dispatch generation
and unresolved activity remain current, and shutdown waits for a running pass before
closing forum storage.

Cancelled result bytes remain retained. Stop does not rewrite unknown SSH effects
as rollback. Scheduled package runs are disabled and outside the current causal
descendant contract. The migration candidate may test upstream workflows, but this
production contract does not change until the candidate's lifecycle and effects
behavior is proven.

Deployment drain rejects new launches and prevents completed results from waking a
parent while shutdown is being prepared. Pending delivery alone does not block
shutdown; active, uncertain, and effects-unknown work does. Agentd quiescence
blockers preserve aggregate counts and include at most 20 deterministically ordered
opaque run diagnostics (`run_key`, `run_id`, `execution_state`, and
`effects_state`), with cap/truncation metadata and no task, output, or path data.
See [`redeployment.md`](redeployment.md) for quiescence and repair operations.

## Execution targets

Role and execution location are separate decisions. Omission means local execution.
A remote leaf must select an administrator-configured named SSH target and run
asynchronously so transport ambiguity has a durable ledger.

SSH never falls back to local execution. A failed or timed-out mutation may have
continued remotely and therefore reports `effects_state=unknown`. Operators must
inspect and reconcile those effects before retry or deployment. See
[`config/extensions/SSH.md`](../config/extensions/SSH.md).

## Retention and manual resolution

Agentd exposes a deterministic retention dry run and applies conservative cleanup
only to proven-terminal, explicitly non-resumable bulky lifecycle logs with
settlement proof. Child sessions, resumable work, pending results, malformed
records, and uncertain state remain protected.

Manual delivery dismissal, effects resolution, or uncertain-run quarantine is an
audited last resort. These actions preserve evidence rather than editing history to
look cleaner. Exact endpoints and operator requirements are documented in
[`redeployment.md`](redeployment.md).

## Trust boundary

Subagent lifecycle controls coordinate processes running under the same runtime
UID; they are not cryptographic authentication and do not confine arbitrary shell.
The standalone container/user boundary, explicit tool profiles, loopback-only
agentd surface, locked SSH target account, and review discipline remain part of the
security model.
