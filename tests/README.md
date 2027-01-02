# Tests

This directory contains repo-level tests that can run both locally and in CI. CI
should call these scripts rather than embedding test logic directly in workflow
YAML.

## Test philosophy

Tests in this repo are branch gates for Monika's runtime. They should be:

- **Lean** — check the failure mode directly and avoid broad end-to-end flows when
a smaller invariant gives the same signal.
- **Non-flaky** — no dependency on live model providers, external APIs, wall-clock
race assumptions, or mutable production state unless a test is explicitly marked
as a canary.
- **Locally runnable** — the same command used by CI should work from a developer
shell with Docker available.
- **Isolated** — smoke tests must use throwaway containers, ephemeral data, and no
live memstore database or host-mode Monika mounts.
- **Readable** — logs should show the image under test, what was verified, and the
first useful diagnostic on failure without dumping large raw payloads.

## Runtime baseline

Host-side runtime smoke fixtures require Node.js 26, bash and ripgrep in addition
to Docker. The container CI explicitly installs host ripgrep on both runner
architectures; remote-search parity checks use its real glob engine, not just
mocked output. The tested runtime image independently provisions its own rg/fd.

Runtime images and CI use Node.js 26 LTS. Monika and Forum build/runtime stages
use the same explicit official Node/Trixie slim image version. Memstore is built
and tested with Go 1.27.3 on Trixie, matching Monika's runtime C-library generation
because its SQLite driver uses CGO. Its module's Go 1.22 language minimum is
unchanged; that is not the compiler used for release builds. Both container PR
gates build and smoke-test natively on amd64 and arm64 before merge. Both smoke
scripts reject a non-26 Node runtime and a non-Trixie Debian base; Forum additionally
opens SQLite and checks a bound-parameter write/read round-trip rather than merely
requiring the JS wrapper.

Node 26 no longer includes Corepack. Outside the Monika image, bootstrap
`corepack@0.36.0` explicitly and activate `pnpm@11.21.0`, as described in the
[Forum quick start](../services/forum/README.md#quick-start-local).

## Forum tests

Forum source tests live under `services/forum/`. Repo-level wrappers live in
`tests/forum/` so CI can call scripts rather than embedding test logic directly
in workflow YAML.

```bash
tests/forum/unit.sh
tests/forum/e2e.sh
```

See `tests/forum/README.md` for the split between Vitest, mocked Playwright E2E,
and opt-in live backend canaries. The unit wrapper also smoke-tests transitive
Glob/Minimatch compatibility through js-beautify and EditorConfig. Forum unit coverage verifies that dedicated
subagent child paths are omitted from both normal sync and direct import paths,
and that channel-neutral canonical utterances project individually; live-first and
sync-first races converge on identical transformed body, metadata, parent, follow-up,
and attachment handoff state without a fake user post. Deployment-admission tests
cover token auth, response DTO shape, idempotent ownership renewal/expiry, Pi-sync pause/wait/resume,
preparing revocation, acquired publication rollback, tracked in-flight agent/Director work, delayed handoff races,
explicit-dispatch atomicity, pending/running forks, and global durable blockers.

The temporary-chat contract runs with a local fake model endpoint, isolated agentd
and in-memory forum database. After the same frozen installs as below, run
`cd services/forum && pnpm exec tsx --test ../../tests/integration/temporary-chat.test.ts`.
It checks owner isolation, discovery exclusion and retry-safe attributed projection.
`services/agentd/test/temporary-chat.test.mjs` covers retention with a controlled clock.

## Agentd/forum integration tests

The integration gate first checks that Monika and Forum retain identical explicitly
versioned Node/Trixie bases, and that the CGO memstore build stays on Trixie with
its FTS5 tests enabled:

```bash
node --test tests/integration/container-baseline.test.mjs
```

The cross-service fork-boundary contract test expects frozen dependency installs
for both services, then exercises a real Pi `SessionManager`, the actual agentd
HTTP snapshot endpoint and fork operation, and the forum's projection intersection
and durable materialization:

```bash
pnpm --dir services/agentd install --frozen-lockfile
pnpm --dir services/forum install --frozen-lockfile
tests/integration/fork-boundary-contract.sh
(cd services/forum && pnpm exec tsx --test ../../tests/integration/codemode-trace-contract.test.ts)
```

It uses only temporary sessions, an in-memory forum database, and ephemeral
attachment/ledger roots. The `integration-checks` branch gate runs this test when
agentd, forum, or integration-contract files change.

## pi-subagents candidate preparation

The image build runs the patched tool description, activation and skill policy
unit tests. Runtime smoke checks the installed [delegation policy](../docs/subagents.md#discretionary-delegation)
so upgrading the patch cannot silently drop user or project opt-outs.
Smoke also verifies the bundled `ui-ux-reviewer` is present. Run
`node --test tests/stateful-memory/child-context.test.js` to check profile tools,
model tiers and context isolation; [rendered UX review](../services/forum/docs/UI_UX_REVIEW.md)
is a separate project procedure.

The image installs the reviewed 0.89.1 package. Its offline source preparation
harness remains available independently of installation:

```bash
node --test tests/pi-subagents-candidate.test.mjs
# Optional offline fixture: verifies every exported Git blob and executable mode.
MONIKA_SUBAGENTS_CANDIDATE_SOURCE=/path/to/pinned/upstream \
  node --test tests/pi-subagents-candidate.test.mjs
scripts/prepare-pi-subagents-candidate <clean-reviewed-source> <temporary-destination>
```

CI obtains the exact pinned Git object as setup and requires the full offline
fixture test; developer runs can omit the fixture. No upstream code or package
installation is executed by this check.

The preparation command verifies the exact upstream commit, tree, package
manifest, and lockfile, then exports the Git object without npm installation or runtime
writes. It does not fetch mutable refs and must not be pointed at live runtime
paths. The migration inventory and staged validation matrix are in
[`docs/pi-subagents-migration-0.89.1.md`](../docs/pi-subagents-migration-0.89.1.md).

## Agentd tests

Provider-independent Pi lifecycle and workspace-loading tests live under
`services/agentd/test/`:

```bash
cd services/agentd
pnpm test
```

The container build runs this suite after installing agentd's frozen production
lockfile, so the tests exercise the same Pi packages shipped in the image.
Pi integrity coverage additionally exercises safe appends to JSONL without a
trailing newline, label-boundary remapping when forking compacted history,
execution-time tool cwd with explicit factory fallback, and a real Pi tool loop
that defers extension notices until after tool results and compacts before its next
provider request. Its provider and summary are synthetic; no live model calls or
credentials are used. Upgrade coverage also exercises custom-message run-start
context with busy setup, exactly-once canonical settlement, operator-only SDK
diagnostics, retrieval progress distinct from acceptance, and an explicit credentialless preflight rejection independent of
built-in model defaults. Memory tests cover user-only enrichment query selection
and topic/persona boundaries for user and custom child runs. The agentd test command creates explicit temporary runtime, result/session, and
runtime-instance roots; tests must never inherit the live `/data/pi-subagents`
root. Session-resolution coverage proves known-path dispatch reads only one target
amid 1,800 decoys and rejects containment escapes, symlinks, malformed/mismatched
headers, unresolved fork candidates, and ancestor-directory swaps both after
opening the validation descriptor and around Pi's unavoidable pathname reopen.
Shutdown seam tests prove HTTP/SSE termination and forced exit remain bounded when
canonical cleanup is fenced. Forum server tests additionally open real topic-state,
notification, and chat SSE sockets, prove Fastify close ends them before drain,
exercise broken-stream and exactly-once chat-presence cleanup, reject late registration,
preserve finite-request drain, and cover the 60-second hard watchdog with fake timers
plus a real subprocess/socket proving immediate nonzero exit while a finite handler is
pending. HTTP safety coverage uses a real aborted HTTP socket
and keeps reset/destroyed clients from terminating agentd while preserving ordinary
errors. The subagent lifecycle tests use temporary files and injected process
inspection—no Docker timing, sleeps, model calls, or live state. They cover
passive restart recovery with zero recovered Pi messages/transcript writes,
structurally validated canonical settlement after exact claim, explicit
`awaited`/`follow_up`/`silent` delivery, audited manual delivery resolution,
durable origin and pre-spawn launch capture, event-independent convergence of
stale loaded leases, strict process-terminal proof, container-epoch legacy
migration, same-runtime PID/start-identity survival and death, fail-closed
traversal, audited quarantine, grouped item-adjacent follow-up attribution,
canonical-session Stop Robot cancellation for loaded/unloaded parents, scoped
nested custody and top-level/nested fixed-point discovery, idempotent operation
recovery, symlink-safe control records, preserved effects uncertainty, explicit scheduled-run
non-support, runtime-root isolation, scoped nested result paths, delivery
acknowledgements, stale-inventory rejection, and conservative
14-day compaction that protects resumable/unproven history. Analytics coverage
includes calendar-aligned partial day/week buckets, privacy-safe schema mapping,
URL filter normalization, stale-request fencing, responsive keyboard-inspectable
charts, and sortable client pagination without a model provider or live session.
The reviewed pi-subagents patch wraps its unit,
integration, and E2E scripts in a fresh HOME, temp runtime/results/session root,
and runtime-instance path, so package tests cannot touch deployment state. Forum
tests cover typed marked-versus-markerless agentd failures, terminal lifecycle
classification with manual retry, preserved indefinite exact-identity transport
retries, loaded-only startup reattachment, dispatch-generation retry/cancellation
fencing, bounded uncertain stop results, canonical unloaded-parent
stop, no-Continue gating, text-only interrupted-trace freezing, and dashboard
blocker/delivery/history grouping.

## Codemode tests

The agentd suite includes `test/codemode.test.mjs`, which loads the shared bundled
extension and executes the real QuickJS/WASM VM with synthetic provider turns. It
covers intermediate-output privacy, nested IDs/metadata, normal hooks and argument
validation, inactive tools, finite deadlines, cooperative abort and unawaited-call
cancellation, per-script call/concurrency bounds, and branch-aware store behavior.
A four-file batch-read trial checks more than 100-fold result reduction. Claude
adapter tests cover stable aliases, historical replay and explicit tool choice.
Forum tests cover nested trace persistence/presentation without duplicate rows.
No live provider, production session, forum or memstore state is used.

## Web search tests

The native-first web search helper has dependency-free Node coverage with fully
mocked HTTP and model-registry boundaries:

```bash
tests/web-search.sh
# equivalent focused invocation:
node --test tests/web-search.test.mjs
```

The suite covers provider/session ordering and legacy migration, native pool
origin and catalog validation, all three native wire protocols, resolved auth,
Exa/Brave/Tavily compatibility, sequential fallback, cancellation and deadlines,
cooldowns, response bounds, URL sanitization, redaction, and exhaustion. It never
uses provider credentials or live network services.

## Image context tests

```bash
node --test tests/image-context.test.mjs
# Installed Pi integration (skips outside a runtime unless MONIKA_PI_SDK_PATH is set):
PI_OFFLINE=1 node --test tests/image-context-pi.test.mjs
```

Dependency-free tests cover encoded-byte and count limits, newest-user image
protection, long tool sequences, re-reading, custom attachments, branch/resume
selection, explicit omission references, configuration and canonical immutability.
The runtime smoke test requires the bundled policy files and runs the real Pi
provider-payload capture test inside the throwaway image. It loads the actual
extension, captures a full synthetic 20 MiB replay before network I/O, verifies
bounded image input and system/tool-state preservation, and checks that original
canonical entries remain unchanged. No API credentials are required.

Private recovery validation should use a mode-`0700` temporary directory and a
copy of the affected JSONL, never the live session. Load only this extension in
isolated Pi state, with no tools, memory extensions, project resources, automatic
compaction/retry/cache warming, or forum publication. First check provider input
offline; then explicitly interrupt prior tasks with a tiny text-only prompt and
force HTTP/SSE so cached WebSocket deltas cannot hide a replay failure. Use a
short deadline and a small response request. Do not publish private transcripts,
payloads, credentials or image data in Git, CI artifacts or logs. A successful
response should report relevant thread decisions and acknowledge omitted visual
context. Compare the original session hash before and after. Matching context
windows on cheaper models do not establish identical transport behavior; verify
the original failing model separately.

## Image generation tests

Native image generation has dependency-free Node coverage with fake model
registries, HTTP responses, and forum publication:

```bash
node --test tests/image-generation.test.mjs
```

The suite verifies the OpenAI Responses and raw Gemini request protocols,
resolved-auth headers and preserved controls, mixed-operation registration without
losing chat metadata, no retry/fallback on failures or cancellation, bounded and
signature/pixel-validated inputs and output, mode-`0600` exclusive saves, canonical
forum-topic selection, attachment-ref ordering, sanitized publication failure, and
retry from saved bytes without another model call. It never uses provider
credentials, live network services, or live forum state.

## Stateful-memory tests

Progressive recall selection, excerpt bounds, pagination, enrichment budgets,
stateful-memory configuration/shutdown, and pi-subagents child context boundaries
have provider-independent Node tests:

```bash
nix-shell -p nodejs_26 --run \
  'node --experimental-default-type=module --test \
    tests/stateful-memory/recall-utils.test.js \
    tests/stateful-memory/child-context.test.js \
    tests/stateful-memory/lifecycle.test.js'
```

The lifecycle suite verifies global config follows `PI_CODING_AGENT_DIR` despite a
disposable `HOME`, retains the documented HOME fallback, validates shutdown save
policy, waits for exact durable job completion with bounded failure/timeout behavior,
and closes the memstore client even when submission fails. The child-context
suite verifies topic-only specialist prompts, the
`monika-delegate` stable persona trio and first-person bounded-continuation framing,
absence of ambient WAKE/FACTS/observations, read-only recall exclusively for the
Monika delegate, the Terra/Sol profile policy, parent delegation guidance, explicit
extension allowlists, and child-local compaction without persistence.

Memstore's Go suite covers FTS search, save deduplication, and append-only observation
supersession/retraction. The Monika image build runs it with CGO/FTS5 before compiling
the shipped binary on every architecture. To run it directly:

```bash
nix-shell -p go gcc --run \
  'cd services/memstore && CGO_ENABLED=1 go test -tags fts5 ./...'
```

## Agent runner tests

Runner argument and wrapper mapping have provider-independent Node coverage:

```bash
node --test tests/agent-runner.test.mjs tests/runtime-supervision.test.mjs
```

The suites prove full extension/skill/template/context discovery remains the default,
each opt-in isolation control reaches Pi, no-session versus save-session archival
policy is explicit, explicit output is never deleted, runner scratch cleanup remains
bounded to runner-owned paths, runtime Git configuration survives scratch `HOME`, and
foreground command exit/signal status is preserved. The
container smoke separately exercises both runner archive policies, essential-child
failure during command mode, and PID 1's graceful memstore shutdown with isolated data.
Unit signal checks wait for the command's own acknowledgement after inherited
signal dispositions have been reset; a supervisor spawn acknowledgement alone
can race SIGINT setup. Container command-mode checks use the supervisor's captured
foreground PID rather than inferring readiness from memstore startup. Bounded
deadlines only prevent a broken fixture from hanging the test.

## SSH transport and relocation

Run:

```bash
node --test \
  tests/ssh-lock.test.mjs \
  tests/ssh-relocate.test.mjs \
  tests/ssh-search-transport.test.mjs
```

These suites use pure state-machine, fake-process, and local fixed-script boundaries;
they never contact a real SSH host. They cover locked-target integrity, stdin-framed
positional transport (including empty, trailing-newline, and large values), atomic
large-file writes, symlink rejection, hostile grep/find values, no-match and
invalid-input exit codes, mode-safe UI failures, semantic relocation errors,
unavailable-state reporting, and read/write transition fencing. Mandatory CI must not depend on Stanza; any Stanza
canary is manual, read-only, and must not touch the live checkout.

## Smoke tests

### `smoke/monika-runtime.sh`

Validates that a Monika runtime image can start in standalone mode and bootstrap
Pi enough to serve agentd requests.

```bash
docker build -f Containerfile -t monika-test .
tests/smoke/monika-runtime.sh monika-test
```

The script verifies:

1. the container starts with bundled `/app/.pi` state and ephemeral `/data`;
2. memstore creates its Unix socket;
3. agentd answers `/healthz`;
4. default and save-session one-shot runners complete before their short timeout with ambient stateful-memory and isolated data; the default writes no transcript archive, while save-session uses a real JSONL origin and waits for its exact durable save; after an event-driven foreground-command readiness handshake, PID 1 preserves exit/signal status, treats essential-child death as fatal during command mode, and gracefully stops memstore;
5. `pi --version` reports the repository's exact lockfile-installed Pi pin; ordinary startup has `PI_OFFLINE=1`; regular TUI mode, explicit MCP/tool-search/duplicate-codemode built-in exclusions, and shared native codemode activation are present; settings/npm/git are linked to isolated `/data/pi-agent-packages`; overlapping custody roots fail before initialization; image defaults, browser seed, nutrient-skills absence, deterministic local failed-install immutability, object-form package filters, stale temp siblings, and Pi-managed listing/loading after replacement are verified;
6. npm's 10-day dependency cooldown, Pi's reviewed transitive lockfile, pnpm 11.21.0 with fail-closed 10-day release-age enforcement, and the pinned agent-browser version are active;
7. the reviewed pi-subagents 0.37.2 gitHead (`533033f0e906e85fdb0e909ce27a7c499ffb6485`) is installed, the dedicated runtime/session/operator roots are global, the operator root exists with mode `0700`, unsafe relative or shared top-level operator-root overrides fail startup, a container runtime identity exists, durable pre-spawn launch/drain and artifact-finalization patches are present, forked children use per-run directories, `defaultExtensions=[]` and isolated child profiles are configured, and legacy force-tools/delegate extensions are absent;
8. interactive project-trust state is linked into persistent `/data`;
9. agentd sends a complete Pi turn to a local OpenAI Responses fixture, which requires `codemode`, `pi_run`, `browser`, `web_search`, `ci_wait`, `generate_image`, `subagent`, `bg_wait`, `subagent_supervisor`, and stateful-memory's `recall` tool while rejecting the legacy `delegate` tool;
10. every strict function schema in the serialized request satisfies OpenAI's
   `additionalProperties: false` and required-property rules;
11. a first-action pending Pi reservation is included in approximate health and authoritative quiescence, and a durable existing-session claim using the exact canonical path evicts idle agentd, blocks reopen/deployment, heartbeats, and releases cleanly;
12. agentd quiescence reports the reloaded idle conversation and deploy drain closes it;
13. a replacement container sharing only isolated `/data` restores that drain and Pi package state, reapplies image-owned non-package defaults, rejects new work, and becomes healthy only after cancellation clears the durable drain state;
14. `scripts/deploy-if-safe --backup-only` can acquire/cancel mock forum deployment admission and create and verify an isolated runtime capsule backup;
15. the container stops cleanly on SIGTERM;
16. isolated second runtimes exit nonzero and reap their sibling when either agentd or memstore dies unexpectedly.

Agentd route integration tests, rather than this container smoke, cover ownership-record process-restart survival for heartbeat, promotion, and fencing by capability.

The model fixture runs in a second throwaway container on an isolated Docker
network. It exercises Pi's real extension loading, tool serialization, provider
request, streaming response parsing, and agentd turn lifecycle without contacting
an external provider. This catches invalid strict tool schemas during image CI;
real-provider canaries remain separate because they require secrets, network
availability, and quota. Provider-independent agentd lifecycle coverage also
lives in `services/agentd/test/`, including separate ordered outward messages, the distinction between Pi's
`agent_end` and idle-only `agent_settled`, v1/v2 origin provenance, durable grouped
retry contributors, mixed structured/legacy attachment dedupe, and no-follow
legacy artifact descriptor/TOCTOU checks. Retention fixtures match
real package status files by omitting redundant `asyncDir`; tests verify that the
scanner supplies the scoped containing path while conflicting explicit paths fail
closed.

### `smoke/deploy-if-safe-drain-lifecycle.sh`

Validates the deploy script's agentd drain lifecycle using stubbed `docker` and
`curl` commands. It does not contact the live runtime or Docker daemon.

```bash
tests/smoke/deploy-if-safe-drain-lifecycle.sh
```

The script verifies:

1. the canonical Forum Compose dependency remains `service_healthy`, while a forum-only image update does not drain agentd;
2. every applied update acquires forum admission, renews the same owned lease immediately before each replacement boundary, and fails closed before the affected replacement when that lease is lost or expired—including between the two stages of a joint update;
3. Compose begins while the process-local forum marker exists; forum replacement clears it, replacement cancel is an idempotent no-op, and Monika-only/backup-only explicitly cancel the surviving lease;
4. a monika image update starts drain before backup;
5. the deploy script renews durable drain immediately before Compose runs;
6. a Monika replacement is applied only while both the forum-admission and durable-drain markers exist;
7. a joint update replaces Monika alone, cancels and proves agentd healthy, renews the still-running forum's admission lease, and only then replaces Forum alone—never passing both dependency-linked services to one Compose invocation;
8. agentd drain cancel and healthy/undrained proof precede bounded forum `/readyz`, bounded forum admission cancel, `compose ps`, and pruning in that order;
9. a readiness failure still attempts bounded best-effort forum cancellation through the exit trap, while a later no-image-change retry must prove `/readyz` instead of reporting false success;
10. an exact admission `404` uses bounded legacy quiescence initially and before every replacement boundary—twice for one changed service or three times for a staged joint update—while never claiming a lease.

This protects the old stuck-drain failure, the joint-update Compose health-dependency cycle, and the forum quiescence-to-restart race, including release on success and failure.

### `smoke/stable-release-channel.sh`

Validates stable image selection with stubbed GitHub API, Docker, and runtime API
boundaries. It never contacts GitHub, a registry, Docker, or the live runtime.

```bash
tests/smoke/stable-release-channel.sh
```

Coverage generates its valid fixture through the same
`scripts/write-stable-manifest` producer used by the Stable workflow, checks that
output against an independently pinned v1 object, keeps unset
selection on the established `:main` defaults, leaves backup-only independent of
image-channel validation, proves paired explicit deploy overrides and rejects
one-sided/empty values, validates exact stable digest references, bounded API calls,
canonical/custom credential separation, and OCI revision labels, and fails malformed,
missing, unavailable, wrong-version,
wrong-tag/commit/repository/digest metadata before quiescence without Python
tracebacks. It also checks forward ancestry, downgrade/missing/unknown migration
fences and the one-shot acknowledgment, verifies an available stable update enters
the established admission/drain lifecycle, and keeps public-ingress reconciliation
before stable API resolution.

### `smoke/compose-agentd-port.sh`

Statically checks that Compose keeps agentd on internal port 7724 for service
health and forum traffic while `MONIKA_AGENTD_PORT` changes only the host-side
loopback publication.

```bash
tests/smoke/compose-agentd-port.sh
```

### `smoke/backup-doc-contract.sh`

Checks that the operator docs continue to distinguish local redeploy capsules,
transient Btrfs capture, portable restic restore and standalone WORM recovery, and
retain the canonical path/offline-custody safety statements. It is static and does
not contact B2 or the live runtime.

```bash
tests/smoke/backup-doc-contract.sh
```

### `smoke/forum-runtime.sh`

Validates that a forum runtime image starts, serves health and static frontend,
and contains only production dependencies.

```bash
docker build -f services/forum/Containerfile -t monika-forum-test ./services/forum
tests/smoke/forum-runtime.sh monika-forum-test
```

The script verifies:

1. the container starts with ephemeral state and a dummy agentd URL;
2. `/healthz` returns `{"ok":true}` because liveness is deliberately independent of backend readiness; shared route tests behaviorally cover the exact unprefixed `/readyz` handler used by Compose in both ready and unavailable states;
3. `GET /` serves the built frontend HTML;
4. representative dev-only packages (vitest, vite, typescript, eslint, prettier,
   vue-tsc, playwright, husky, lint-staged) are absent from `node_modules`;
5. runtime-critical packages (tsx, fastify, better-sqlite3, sharp) are present;
6. workspace packages (core, contracts, adapters) are present with source files;
7. build toolchain (python3, make, g++, pnpm) is absent from the runtime image;
8. native modules load successfully, including a real Sharp JPEG transform and metadata read. The Containerfile performs
   the same Sharp transform against the production deployment during every architecture-native image build, before
   publication.

## Test compose

`tests/compose.monika-runtime.yaml` is a test-only standalone compose file for
manual runtime startup with ephemeral Docker volumes. It is not a deployment
template. Use `compose.yaml.example` for real deployments.

```bash
docker compose -f tests/compose.monika-runtime.yaml up -d
docker exec -it monika-test pi
```

## Disposable subagent workflow canary

```sh
node tests/smoke/subagents-workflow.mjs <runtime-image>
```

This uses a local strict synthetic provider, disposable runtime data and an
isolated Docker network. It must never mount live memstore or runtime state.
It forces an ordinary stop with a delayed awaited workflow, then checks for a
hidden reminder, exact claim and parent-only action without a second user prompt.
A separate gated `follow_up` workflow must produce exactly one parent continuation
with the correct canonical origin and settled delivery. It also checks durable
cancellation of silent work, passive restart and quiescence.

### Credential custody

`node --test tests/secret-run.test.mjs tests/secret-consumption.test.mjs` checks the CLI wrapper and real broker together with disposable credentials, including rotation and revocation.

`node --test tests/ci-wait.test.mjs` exercises managed CI polling with a virtual clock, including delayed checks, head changes, pagination, interruption and retry limits.

`node --test services/credentiald/*.test.mjs` exercises import from the real
legacy format with disposable records and the management API. Run
`tests/smoke/credentiald.sh <image>` to check initialization, HTTP writes and
reopening a disposable volume without a network or host data mounts. See
[`services/credentiald/README.md`](../services/credentiald/README.md).

`tests/smoke/credentiald-compose.sh <image>` uses the Compose overlay with a
Node protocol fixture instead of a production Forum and reopens an offline copy
of the credential database. It does not exercise a complete stack upgrade.

`tests/smoke/credentiald-upgrade.sh RUNTIME_IMAGE FORUM_IMAGE CREDENTIALD_IMAGE`
uses three local images with private networks, disposable state and no published
ports. It seeds the legacy client and synthetic Forum metadata, rejects an
inconsistent copy, migrates offline, checks workspace masks, exercises the new
Forum client and general checkout (including stdin delivery to Python and denial after disable), then reopens the untouched legacy store. It does not exercise
browser login, merge concurrent writes, or test external provider access.

The upgrade rehearsal also signs an actual disposable commit through the
runtime CLI. `tests/smoke/credentiald-signing.sh <credentiald-image>` separately
verifies the detached signature and inspects an ephemeral SSH certificate.
Neither test needs an external account or production key.

`tests/smoke/credentiald-transport.sh <runtime-image>` uses a disposable,
networkless TLS fixture to check authenticated smart HTTP push/fetch and a
forge API request. It does not connect to a real provider.
