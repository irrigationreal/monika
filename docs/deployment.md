# Standalone deployment

Monika runs as two coordinated application containers:

- `monika` owns Pi, agentd, memstore, tools, extensions, and memory lifecycle;
- `forum` owns the web UI/API and its projection database.

The tracked [`compose.yaml.example`](../compose.yaml.example) is the canonical
standalone deployment template. Copy it to ignored `compose.yaml` and keep
host-specific changes out of Git. Monika and Forum use the same explicitly versioned
official Node.js 26 LTS image on Debian 13 (Trixie) slim; Monika no longer installs
Node through NodeSource. Memstore is compiled and tested with Go 1.27.3 on Trixie,
keeping its CGO/SQLite build and runtime on the same C-library generation. The Go
compiler is build-only and is not shipped in the runtime. Keep these native
build/runtime bases aligned when updating them; CI checks their declarations and
builds/smokes both architectures. Distribution codenames remain explicit rather
than following a floating `slim` or `stable` alias.

Monika currently ships Pi 1.6.0; the CLI and agentd SDK are upgraded together from
reviewed lockfiles so their session, extension, and transitive dependency APIs
cannot drift between runtime layers. Node 26 does not bundle Corepack, so the
images install pinned Corepack 0.36.0 before activating pnpm 11.21.0. Interactive Pi explicitly uses regular TUI mode for tmux scrollback.
Built-in MCP and tool-search remain disabled. Native codemode is available through
a shared bounded CLI/SDK wrapper alongside ordinary tools; its duplicate CLI
built-in remains excluded. Direct model globals and child-profile adoption are
disabled. Parent `pi-subagents` tools use the bundled extension's explicit eager activation so model changes
do not silently remove delegation capability; Claude-route aliases remain a projection
of those native tools. See [Codemode](codemode.md) for activation, limits and trace
boundaries.

Cache warming is explicitly set to `streaming`, retaining active-run warming
rather than Pi 1.5.1's new idle-between-runs default. This avoids silently adding
background provider traffic or charges. The upgrade retains existing custom pool
providers, selected models, and patched pi-subagents 0.89.1; new stock model
catalog entries do not establish pool availability. Anthropic message threads are
not opted into for pool gateways. Pi JSONL remains version 3; no forum database
migration is required. SDK startup diagnostics and model-fallback warnings go to
agentd's operator logs, not public forum events.

## Start from published images

```bash
cp compose.yaml.example compose.yaml
mkdir -p runtime
test -e runtime/persona || cp -a config/persona runtime/persona
export MONIKA_WORKSPACE="$(dirname "$(pwd -P)")"

docker compose pull
docker compose up -d
```

Run these commands from a checkout whose directory is named `monika`. The
workspace override maps its parent into the containers as `/workspace`; use an
explicit repository parent instead if the checkout lives elsewhere.

The guarded persona copy initializes the persistent mount from the tracked
defaults. Subsequent runs and image updates do not overwrite the deployment's
evolving persona.

The forum listens on host loopback port 4310 by default. Agentd uses fixed port
7724 inside the Compose network and publishes it on host loopback port 7724 for
health and deployment automation; it is not a public API. `MONIKA_AGENTD_PORT`
changes only that host-side published port in Compose. Compose waits for the
supervised Monika runtime (memstore socket plus healthy, undrained agentd) before
starting the forum, and uses the forum's minimal `/readyz` backend readiness for
the integrated container health check. Outside Compose, the image healthcheck
continues to honor `MEMSTORE_SOCKET` and an explicitly configured internal
`MONIKA_AGENTD_PORT`. Public `/healthz`
remains liveness-only. If agentd or memstore exits unexpectedly, PID 1 stops the
sibling and exits nonzero so `restart: unless-stopped` can recover the complete
runtime instead of leaving a partially alive container. When the image is invoked
with an explicit command (including runner mode), PID 1 does not `exec` away this
ownership: it forwards SIGTERM/SIGINT, preserves the foreground command status, and
gracefully terminates and waits for memstore after the command completes.

Open interactive Pi inside the runtime:

```bash
docker exec -it -w /workspace/monika monika pi
```

A fresh Pi TUI is initially an unmaterialized launcher and does not claim a
session merely by opening. Its first input or launcher bash action durably reserves
ownership fail-closed before work, then promotes the pending record after Pi creates
and agentd validates canonical JSONL. `/resume` still claims the selected existing
target before switching. Used launchers and claimed sessions remain fenced across
agentd restart. Agentd `/healthz` reports an approximate cached count of both
pending and claimed ownership; use `/v1/admin/quiescence` for the freshly pruned,
authoritative set.

Ordinary Pi and agentd startup uses `PI_OFFLINE=1`. This gates Pi's automatic
startup package resolution and update checks; it does not authorize or prohibit an
explicit `pi install`. Package administration remains Pi-owned. Administrator
commands set `PI_OFFLINE=0` explicitly to record online-maintenance intent rather
than as an authorization mechanism:

```bash
docker exec -it -e PI_OFFLINE=0 monika pi install npm:package@1.2.3
docker exec -it -e PI_OFFLINE=0 -e GIT_TERMINAL_PROMPT=0 monika \
  pi install git:github.com/owner/repository@<commit>
docker exec -it -e PI_OFFLINE=0 monika pi update --extensions
docker exec -it -e PI_OFFLINE=0 monika pi remove npm:package
```

Keep Git terminal prompting disabled for package maintenance so an unexpected
credential challenge fails visibly instead of blocking Pi. Configure a reviewed
credential helper or SSH source explicitly when an administrator intends to install
a private package.

Perform package maintenance only after the forum and agentd report no active or
queued work, then recreate Monika through the normal safe deployment path. Loaded
conversations do not hot-reload package resources, so continuing before recreation
can mix old and new package code in one runtime. Never run package maintenance from
a second container against live Monika state.

Pin install sources explicitly and back up `runtime/data/pi-agent-packages/`
before package maintenance. Exact npm pins, including `pi-agent-browser`, rotate
only with `pi install npm:name@NEW_VERSION`; `pi update --extensions` does not
change an exact npm version in settings. A failed install is not written to
`settings.json`; Pi installs first and persists the package choice only after
success. To roll back package maintenance, stop the runtime and restore the whole
package-state backup (settings plus `npm/` and `git/`) together; do not mix a
settings file from one revision with install trees from another.

The default workspace mount maps `/home/monika/repos` on the host to `/workspace`
in both containers. Override it before Compose starts when needed:

```bash
MONIKA_WORKSPACE=/path/to/repos docker compose up -d
```

## Build locally

The Compose template also contains build definitions. To build both application
images from the checkout:

```bash
docker compose up -d --build
```

To build only the Monika runtime image:

```bash
docker build -f Containerfile -t monika:dev .
```

Use [`tests/compose.monika-runtime.yaml`](../tests/compose.monika-runtime.yaml)
or [`tests/smoke/monika-runtime.sh`](../tests/smoke/monika-runtime.sh) for
throwaway validation. Never mount the live memstore database into a second
container. See [`tests/README.md`](../tests/README.md).

## Persistent state

The image owns software and bundled defaults. The host owns mutable state below
the gitignored `runtime/` directory:

```text
runtime/
├── data/
│   ├── memstore/                  Transcript and observation database
│   ├── pi-agent-auth/             Writable Pi OAuth state
│   ├── pi-agent-models/           Refreshed built-in model catalog cache
│   ├── pi-agent-packages/         Pi settings package choices plus npm/git installs
│   ├── pi-agent-trust/            Interactive project-trust decisions
│   ├── pi-subagents/              Async execution lifecycle and results
│   └── pi-subagent-operator-state/ Delivery custody and operator audit ledger
├── persona/                   Evolving persona, orientation, facts, and dreams
├── pi-agent/
│   ├── sessions/              Canonical Pi JSONL sessions
│   └── skills/                Deployment-local skills
├── import/sessions/           Historical sessions for explicit import
├── forum/                     Forum SQLite database and uploads
├── agentlogs-home/            AgentLogs authentication and configuration
└── secrets/                   Provider, forum, Git, SSH, and signing state
```

The repository checkout plus its `runtime/` directory is the practical local
deployment unit. Keep these as ordinary files and directories rather than
symlinks. Backup consistency, portable recovery, and WORM archives have stricter
contracts documented in [`backups.md`](backups.md).

### Canonical and derived state

Pi JSONL sessions are canonical conversation history. Memstore contains searchable
normalized transcripts and observations. Default no-session runner jobs retain recall
and explicit observation tools but do not automatically archive their transcript.
`RUNNER_SAVE_SESSION=true` creates canonical JSONL and waits for the exact memstore
archive job to commit before shutdown. Forum SQLite contains a projection of Pi
history plus forum-native metadata. Restoring only a derived database is not a
substitute for restoring canonical sessions.

## Secrets

Compose mounts `runtime/secrets/` read-only into the Monika container. Supported
inputs include:

```text
runtime/secrets/
├── auth.json             Optional initial Pi OAuth seed
├── models.json           Optional deployment-owned model definitions
├── keybindings.json      Optional Pi keybindings
├── secrets.env           Provider and search API environment variables
├── forum.env             Forum bootstrap/auth and shared internal tokens
├── git-identity.env      Optional Git name/email overrides
├── gitconfig             Optional complete Git configuration
├── ssh/                  SSH configuration, keys, known_hosts, target descriptors
└── gnupg/                Optional GPG keyring copied into container-local storage
```

Pi OAuth credentials are mutable. At first start, `auth.json` seeds a writable copy
under `runtime/data/pi-agent-auth/`; later token refreshes update that persistent
copy rather than the read-only secret mount. Model catalog and trust state are
likewise persisted under `runtime/data/`.

Pi package-manager state lives under `runtime/data/pi-agent-packages/` and is
linked to `/app/.pi/agent/{settings.json,npm,git}`. On every startup the runtime
atomically rebuilds settings from the image defaults while retaining only the
deployment-owned `packages` array. This intentionally discards other interactive
settings edits, matching the prior image-default behavior. First boot seeds the
reviewed `pi-agent-browser` npm package from immutable image state produced by
`pi install`; `/opt/pi-subagents` remains image-local. Bundled `extensions/`,
`agents/`, and other default resources are never moved into package persistence.

### Claude Code compatibility policy

The bundled `claude-code-use` extension is enabled by default because the
`claude/...` pool route uses an ordinary pool credential and therefore does not
activate Pi's native Anthropic OAuth compatibility path. The adapter supplies
the pool's Claude Code identity, MCP-style custom-tool names, and compatibility
headers while preserving Pi's model-specific beta features.

Native `anthropic/...` behavior is authentication-sensitive. When Pi selects
OAuth, the extension adds only MCP tool aliases; Pi remains authoritative for
identity, betas, and headers. When Pi selects an API key, header-owned auth, or
workload identity, the extension leaves the request unchanged. Do not configure
a native API-key route to impersonate Claude Code merely because it uses the
Anthropic Messages protocol.

Set `PI_CLAUDE_CODE_USE_ENABLED=0` in the deployment environment to disable the
adapter before it registers hooks or aliases. The Compose template defaults the
value to `1`. Disabling it can make custom Monika tools unusable through pool
Claude and native Anthropic OAuth routes. See
[`config/extensions/CLAUDE-CODE-USE.md`](../config/extensions/CLAUDE-CODE-USE.md)
for the exact route and header contract.

Do not commit `runtime/` or store public-ingress connector credentials anywhere
inside the mounted workspace tree.

### Pool model catalog maintenance

The pool-generated `models.json` is an input to deployment maintenance, not an
installer to run inside Monika. Its setup URL and generated catalog contain
credentials. Fetch them into private temporary files, compare model metadata
without printing credential values, and remove the temporary copies after the
review. Running the installer in the container is incorrect because
`/app/.pi/agent/models.json` points to the deployment-owned, read-only
`runtime/secrets/models.json`.

Treat the generated provider/model catalog as the metadata baseline, but make
credential rotation an explicit choice. Pi currently accepts text and image
inputs only; remove unsupported audio/video declarations before activation.
Generated catalogs must still exclude arbitrary
non-text model entries. The bundled `generate_image` extension is the narrow
exception: at session start it adds reviewed, typed image-operation entries to the
existing `codex` and `antigravity` providers without reading `models.json` or
replacing their configured authentication.

Before replacing the active file:

1. retain a mode-`0600` rollback copy outside the repository;
2. validate the complete candidate with the Pi version in the deployed image;
3. inspect validation diagnostics as well as the exit status, because
   `pi --list-models` may report an invalid schema while exiting successfully;
4. replace `runtime/secrets/models.json` atomically while preserving private
   ownership and permissions;
5. verify newly selected models with isolated, inexpensive requests; and
6. recreate Monika only through the normal quiescent deployment path.

`config/settings.json` is the reviewed, image-owned selection policy for models
shown by default. Keep model additions, removals, and default changes there in a
normal pull request; never generate that policy automatically from the private
catalog. Explicit model pins in `config/agents/` are likewise deliberate routing
choices and do not change merely because the pool advertises a newer family.

The Pi default and Forum fallback are **`codex/gpt-6.3-astra` at medium
thinking**. For existing installations check both `CODEX_FORUM_AGENT_MODEL` in
`.env` and the fallback in your local `compose.yaml`; copying the example once
does not track later changes. Explicit selections still take precedence. Keep
`gpt-6.3-astra`, `gpt-6.1-sol` and `gpt-6.1-terra` available under `codex`
in the private catalog for the [child profiles](subagents.md#model-defaults).
The standard Astra route is not a 1M alias. For long sessions the selector
still includes `codex/gpt-6.1-sol[1m]` and `codex/gpt-5.6-sol[1m]`.

Pi cost estimates use the private catalog, not the model selector. Check input,
cache read, output and applicable cache write rates against [OpenAI pricing](https://developers.openai.com/api/docs/pricing/)
and the individual model pages. These USD estimates are not [Codex subscription credits](https://developers.openai.com/codex/pricing/).

#### Candidate acceptance canary

A catalog entry is not accepted because `pi --list-models` can parse it. Before
activating a new model, an operator must validate each exact model ID with the
Pi version shipped in the image:

1. run a text canary that requires the exact response
   `MONIKA_MODEL_CANARY_V1`; and
2. run a real tool round trip in which Pi sends a read-tool call, receives the
   result, and gets the exact follow-up text `MONIKA_TOOL_CANARY_V1`.

Use a throwaway container or another explicitly isolated environment containing
only the candidate catalog and the required provider credentials. Do not run a
candidate catalog in the live runtime or in an environment containing unrelated
shell credentials. Review `apiKey` and header values before loading the file:
Pi supports command-valued credentials, so a catalog is executable
configuration, not inert data. A successful catalog parse or text-only request
is not sufficient; the tool-result request must complete before activation.

An operator may explicitly include currently unavailable routes for future
manual selection. Treat this as catalog registration, not a successful live
acceptance: validate their schema and model references, document unavailable
supply and billing route, and exclude them from defaults, automated routing,
and fallback. They may return an error when selected until supply is restored;
repeat the complete live canary before relying on them. This exception is used
for the curated ordinary Mistral API routes below.

#### October 7, 2026 catalog refresh

GPT-6.1 Sol (`codex/gpt-6.1-sol` and `codex/gpt-6.1-sol[1m]`) and
`grok/grok-4.7-build-fast` passed isolated text and read-tool-result canaries
with the then-deployed Pi 0.87.1 image at medium thinking and are included in
`enabledModels`. Both routes reject the reasoning value sent by Pi when
thinking is off; use a supported reasoning level instead.

The pool advertises Grok Build Fast with a 500k context window and a 1M output
limit. Those are upstream metadata, not independently verified limits; the
small canaries do not establish maximum usable request or output sizes.

At that refresh, the ordinary `pool-mistral` provider was deferred because all
four recommended models failed reasoning-enabled tool-result continuation.
The upstream fix is described in the Mistral configuration section below.

This refresh does not alter Antigravity entries or rotate existing credentials.

#### Curated Mistral routes (October 8, 2026)

Monika configures two separate Mistral providers. Their namespaces distinguish
billing/access routes, even when underlying models or alias names overlap:

| Pi provider | Access route | Enabled model IDs (within provider) |
| --- | --- | --- |
| `pool-mistral-vibe` | Subscription-validated Vibe account | `mistral-vibe/mistral-vibe-cli-latest`, `mistral-vibe/mistral-vibe-cli-fast` |
| `pool-mistral` | Ordinary paid API key | `mistral/mistral-large-4`, `mistral/mistral-medium-latest`, `mistral/mistral-small-latest`, `mistral/magistral-medium-latest` |

A full Pi reference includes both provider and model ID, for example
`pool-mistral-vibe/mistral-vibe/mistral-vibe-cli-latest`. Both providers use
`openai-completions` at the pool's `/v1` route; do not switch transports based
on the pool's separate Cute Code Messages export. No cross-provider fallback
is configured. Selecting the ordinary API provider may incur API charges;
a model name containing `vibe-cli` alone does not establish subscription use.

The two curated Vibe IDs passed isolated text and full medium-thinking
reasoning → read-tool call → tool result → final-answer canaries with the
live pool and Pi 1.1.0 at the time of that validation (not a new Pi 1.6.0
canary). Their generated metadata advertises 262,144 context
and 32,768 maximum output tokens, not independently verified size limits.
Generated zero prices do not establish unlimited or free inference.

The four ordinary API IDs are intentionally selectable but unavailable as of
this review: the pool advertises them with `available_now: false`, and the
last live probe returned HTTP 503, `no live mistral accounts`. This is not a
confirmed usage-limit diagnosis. They are included for deliberate future use
when the operator restores API supply, not claimed to pass current live
canaries. Revalidate them against the live pool before relying on them.

Upstream codex-pool PR #17 fixes generic assistant reasoning replay by
reconstructing Mistral's native thinking content before forwarding a tool
continuation. The four ordinary models passed that full sequence against an
isolated fixed pool with Pi 0.87.1; that historical result is distinct from
current live availability. The shared Messages bridge's historical-thinking
omission remains a separate upstream limitation.

The private deployment catalog added only those six entries, preserving providers,
credentials, and Antigravity configuration; it is not a wholesale import of
the generated pool catalog.

#### December 19, 2026 live-pool catalog review

The live pool Operator API reported 225 catalog entries across 14 providers.
This is a capability inventory, not a deployment policy: it includes aliases,
incomplete metadata, unavailable subscription routes, embeddings, and models
with modalities Pi does not support. The generated export must therefore be
reviewed rather than copied wholesale.

This refresh adds a deliberately small set of current, general-purpose routes to
`enabledModels`:

- `codex/gpt-6.1-terra`;
- `codex/gpt-6.2-sol` and `codex/gpt-6.2-astra`;
- `codex/gpt-6.3-astra`;
- `kimi/k3.1-pro` and `kimi/k3.1-pro-highspeed`; and
- `zai/glm-5.4`.

This review did not add a 1M variant of GPT-6.3 Astra, `gpt-reserve`, or
`codex-auto-review`. The older GPT-6 Astra 1M route is a distinct model.

At review time the catalog reported zero available Antigravity, Claude, Mistral, and
Mistral Vibe routes. New Gemini 4 and Claude entries are therefore not enabled.
MiniMax M4, SubQ, and the large OpenCode Go expansion are also deferred. The
M4 catalog entry currently routes to an OpenCode Go backend that rejects it, and
the other families require a separate provider/transport review rather than
bulk import. Availability is
transient and is not represented in Pi's model schema; revalidate supply and
rerun the canaries before relying on any route.

The deployment-owned `runtime/secrets/models.json` remains the active catalog.
It must be refreshed and replaced atomically during a quiescent deployment after
validation; it is intentionally ignored by Git and is never generated into a
pull request. Provider credentials are preserved rather than rotated by this
refresh.

#### OpenAI Chat Completions compatibility

Antigravity entries currently use Pi's `openai-completions` transport. The
provider catalog must describe an OpenAI-compatible base URL whose `/v1` API
serves `POST /v1/chat/completions`; it must not be treated as an OpenAI
Responses endpoint. Compatibility is an upstream/provider-catalog contract,
not a Monika translation layer. In particular, `compat.requiresToolResultName`
is the Pi metadata switch for providers that require a tool result message to
carry the originating function name. Preserve that upstream metadata and prove
it with the tool round trip above. Do not make Monika the source of truth or
silently patch request shapes in `config/settings.json`; if the endpoint rejects
this contract, leave the model inactive and resolve the catalog/provider issue
upstream.

#### Fixed tiers versus tiered reasoning

The `high`, `medium`, and `low` IDs are explicit upstream model variants; do not
assume that changing Pi's thinking setting changes their server-side tier. The
`tiered` ID may instead select a model whose reasoning tier is negotiated per
request. The pool currently exposes both controls, so Monika preserves the four
IDs without claiming that a Pi thinking level overrides a fixed model tier. The
semantics remain tracked in the upstream pool issue and should be revisited if
that contract changes.

As of the September 24, 2026 pool deployment, all four IDs have passed isolated
text and tool-result canaries against the live `/v1/chat/completions` route and
are included in `enabledModels`. Repeat those canaries after a pool catalog or
Pi transport change before enabling additional variants.

### Web search configuration

`web_search` defaults to the sequential order `native, exa, brave, tavily`.
Set `WEB_SEARCH_PROVIDER_ORDER` in `runtime/secrets/secrets.env` to change the
deployment default, or use `/search_providers provider,provider` in Pi to store an
explicit v2 order in the current session. `/search_providers reset` returns that
session to the deployment default. Existing sessions that explicitly selected
only Brave/Tavily retain their exact legacy order.

Optional external-provider credentials are `EXA_TOKEN`,
`BRAVE_SEARCH_API_KEY` (with `BRAVE_API_KEY` retained as an alias), and
`TAVILY_API_KEY`. Exa is attempted before Brave and Tavily in the canonical
order. Each provider request is bounded and sequential; operational, auth,
quota, timeout, malformed, unavailable, and empty-result failures may fall
through, while caller cancellation stops immediately.

Native search does not depend on the conversation's active model. It discovers
advertised web-search routes from configured pool models in quality order
(Grok, Codex, Antigravity, Kimi, Z.AI, Claude). Set the optional
`WEB_SEARCH_POOL_ORIGIN` to an HTTPS origin when discovery cannot infer one from
at least two configured pool providers sharing an origin. Catalog and native
route requests remain same-origin and use credentials resolved by Pi's model
registry; the extension does not read `models.json` directly. The catalog must
be served at `GET /api/pool/models` using schema version 1 and the native route
contract documented by the pool service. `WEB_SEARCH_NATIVE_ATTEMPTS` may bound
native route attempts from 1 through 4 (default 2).

Only the successful native call's normalized token usage is attached to the tool
result. Failed attempts do not expose raw provider usage or upstream bodies.
All returned answers, titles, snippets, and source URLs are explicitly labeled
as untrusted external web-derived data.

### Image context retention

The bundled `image-context` extension limits images in each chat-model request
without changing canonical JSONL, forum attachments, exports, or saved assets.
It keeps the newest eligible images, at most four image blocks and 8 MiB of
base64 data by default. This applies to image reads, historical user images, and
custom-message image content, including a long sequence of tools in one turn.
Images explicitly attached to the newest user prompt are always preserved and
consume the budget first. An over-budget current user batch produces a warning;
reduce that batch if the provider rejects it.

Omitted image blocks become explicit text placeholders containing a canonical
locator and, when the originating tool call supplies one, a source path. Existing
text notes and tool pairing remain intact. These placeholders are **not visual
summaries**: the assistant must re-read a source for pixel-level work or ask for
the image again when the source is unavailable. A tool image larger than the
entire budget is omitted; inspect a smaller derivative or deliberately increase
the budget. Original local paths may disappear after container replacement.

Deployment overrides in `runtime/secrets/secrets.env`:

- `MONIKA_IMAGE_CONTEXT_ENABLED=0` disables the policy (default `1`).
- `MONIKA_IMAGE_CONTEXT_MAX_IMAGES` sets the image count (default `4`, range 1–128).
- `MONIKA_IMAGE_CONTEXT_MAX_BASE64_BYTES` sets encoded-image bytes (default
  `8388608`, range 1–134217728). This is not decoded file size or a token limit.

Invalid values warn and fall back to defaults. Use normal quiescent deployment
for changes. The hook runs for each request, derives selection from the current
active context, and requires no session migration; resumed sessions are covered.
It does not load omitted bytes into its placeholders, summarize images, or call
another model. The policy is intentionally lossy in model input only and can
invalidate cached WebSocket prefixes as images age out. It is not a total request
size guarantee: text, reasoning replay, tool declarations and protected current
user images can still exceed provider limits. Pool full-replay hardening remains
necessary. Specialist subagents that disable ambient extensions do not inherit
this policy automatically.

### Native image generation

The bundled `generate_image` tool uses Pi's typed image-model registry and its
request-time provider authentication. It is independent of codemode and does not
parse deployment secrets. Codemode scripts use this same tool rather than a
separate model-registry image API. The default `openai` backend uses the existing `codex`
provider credential and sends a non-streaming `POST /v1/responses` request with
OpenAI's native `image_generation` tool. Its registered operation model is
`codex/openai-image-generation`; the separate routing model defaults to
`gpt-5.6-luna` and can be changed with
`MONIKA_IMAGE_OPENAI_ROUTING_MODEL`. This separation keeps session/tool metadata
honest about the image operation while preserving the pool's required chat-model
route.

Set `backend: "gemini"` on a tool call, or set
`MONIKA_IMAGE_DEFAULT_BACKEND=gemini`, to use
`antigravity/gemini-3.1-flash-image`. That adapter calls the raw
`/v1beta/models/antigravity/gemini-3.1-flash-image:generateContent` route so
`generationConfig.responseModalities` and `imageConfig` survive unchanged. The
wire model can be overridden with `MONIKA_IMAGE_GEMINI_WIRE_MODEL` when the pool
publishes a reviewed replacement. Neither adapter retries, fans out, or falls
back after an uncertain request.

The tool generates one image. `model` may explicitly select a registered typed
image model, optionally as `provider/model`; `backend` and `model` must agree when
both are present. OpenAI accepts `format` (`png`, `jpeg`, `webp`), `size` (`auto`,
`1024x1024`, `1536x1024`, `1024x1536`), `quality` (`auto`, `low`, `medium`,
`high`), and `background` (`auto`, `opaque`, `transparent`). Gemini accepts only
`size` (`1K`, `2K`, `4K`). Unsupported controls fail before network I/O.
`reference_paths` accepts at most four signature-validated PNG/JPEG/WebP files,
each no larger than 8 MiB and no larger than 12 MiB together. Generated bytes are
limited to 25 MiB and validated by signature and pixel dimensions.

By default output is written mode `0600` below
`${MONIKA_IMAGE_TEMP_DIR:-/tmp/monika-generated-images}` for inspection. These
temporary files are not persistent across container replacement. `output_path`
is resolved from the session working directory and is created exclusively; an
existing path is never overwritten. Tool results and canonical metadata contain
only path/digest/dimension/provider metadata, never image base64. In a canonical
forum turn the tool uploads the saved bytes and appends the structured attachment
reference before the assistant can answer. If publication fails, the error reports
a `retry_generation_id`; call `generate_image` with that value to verify and
republish the saved bytes without another model request. Direct CLI turns simply
retain the local output and do not require a forum service.

Native pool image controls are requests, not guarantees: live OpenAI and Gemini
canaries returned valid images with dimensions different from the requested size.
The tool reports the actual MIME type and dimensions. Publication recovery must
run from a forum-origin turn in the original topic; CLI and cross-topic retries
are rejected.

Existing output paths are rejected before generation. If a requested-path save
fails after generation (including a concurrent path collision), the tool retains
mode-`0600` temporary custody, records that actual path, and reports a warning
rather than discarding the charged output. If both storage locations fail, it
reports custody failure without automatically regenerating.

## Forum configuration

Copy the example and generate separate random values for the internal attachment
and deploy APIs:

```bash
cp docs/examples/forum.env.example runtime/secrets/forum.env
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Set the resulting values as `CODEX_FORUM_INTERNAL_API_TOKEN` and
`CODEX_FORUM_DEPLOY_TOKEN`. Bootstrap identity also belongs in `forum.env`.

Compose-level settings such as `CODEX_FORUM_BASE_URL`, password/passkey policy,
WebAuthn RP values, registration mode, and default model are interpolated by
`compose.yaml`; an `env_file` cannot supply those `${...}` values. Export them in
the host shell, place them in the ignored root `.env`, or edit the ignored
`compose.yaml` before publishing the forum. The example file distinguishes the two
configuration surfaces.

Forum-specific authentication and migration procedures live in
[`services/forum/docs/DEPLOYMENT.md`](../services/forum/docs/DEPLOYMENT.md).
The cross-service projection contract lives in [`forum.md`](forum.md).

## Network boundary and public ingress

By default both administrative host surfaces bind to loopback:

```text
127.0.0.1:4310  forum liveness/readiness and local UI
127.0.0.1:7724  supervised agentd readiness and deployment control
```

Public traffic should reach only the forum through a trusted reverse proxy or the
optional outbound Cloudflare Tunnel profile. Agentd must not be exposed publicly
without gaining a separate external authentication and authorization model.

See [`public-ingress.md`](public-ingress.md) for the production tunnel boundary,
credential custody, redirects, and verification.

## Forum-managed secrets

The default deployment uses agentd. For managed agent connections and general runtime grants use the [credentiald backend](../services/credentiald/README.md). The settings below describe the legacy backend and migration source.


Forum user secrets are metadata-owned by the forum and encrypted at rest by agentd. Configure the shared internal ECHS token plus a dedicated 32-byte base64 key and persistent path:

```text
MONIKA_AGENTD_API_TOKEN=<same token used by MONIKA_AGENTD_API_TOKEN in the forum>
MONIKA_AGENTD_SECRET_KEY=<base64 of 32 random bytes>
MONIKA_AGENTD_SECRET_STORE_PATH=/data/secrets.json
```

Put `MONIKA_AGENTD_API_TOKEN` in `runtime/secrets/forum.env`, loaded by both
containers. Put `MONIKA_AGENTD_SECRET_KEY` only in
`runtime/secrets/secrets.env`, loaded by Monika, not Forum. Generate each once
using cryptographic randomness (32 bytes, base64 for the encryption key); keep
an independent protected backup of the key. Do not regenerate it during deploys:
changing it makes existing ciphertext unreadable. The ciphertext must stay under
the persistent `/data` mount. Back up ciphertext and forum metadata together.

Do not declare empty token/key entries in Compose `environment`: they override
`env_file` values. Existing ignored `compose.yaml` files are not updated by Git;
remove any such overrides or deliberately configure them. Recreate both services
through the normal quiescent deployment after changing credentials. A broker 401
means the internal token is missing or mismatched, not a browser login failure;
after authentication succeeds, a missing encryption key produces a 503.

The browser secrets page returns metadata only; plaintext is never written to forum SQLite or returned by an API list/detail operation. Legacy storage does not support grants. For general access deploy matching Forum, runtime and credentiald images with the checkout overlay. Existing secrets stay private until explicitly enrolled. The operations network carries plaintext checkouts; keep it private to trusted services. See [general access](../services/credentiald/README.md#general-access).

## Git identity, signing, and SSH

The deployment may provide either environment identity overrides or a complete
Git configuration:

```text
runtime/secrets/git-identity.env
runtime/secrets/gitconfig
runtime/secrets/gnupg/
runtime/secrets/ssh/
```

At startup, `entrypoint.sh` copies the read-only Git configuration and GPG keyring
to writable container-local paths. Git identity defaults to
`Monika <monika@neosynth.net>` unless overridden.

OpenSSH rejects unsafe key ownership and permissions. A typical root-owned secret
layout is:

```bash
sudo chown -R root:root runtime/secrets/ssh
chmod 700 runtime/secrets/ssh
find runtime/secrets/ssh -maxdepth 1 -type f ! -name known_hosts -exec chmod 600 {} +
chmod 400 runtime/secrets/ssh/known_hosts
find runtime/secrets/ssh/targets -type d -exec chmod 500 {} +
find runtime/secrets/ssh/targets -type f -name '*.json' -exec chmod 400 {} +
```

Host mode does not exist. Local tools remain container-local. Infrastructure work
uses explicit interactive relocation or an administrator-configured locked
subagent target. See [`config/extensions/SSH.md`](../config/extensions/SSH.md) for
target descriptors, path boundaries, failure semantics, and transport hardening.

## Host-side Pi launcher

[`examples/pi-host-function.sh`](examples/pi-host-function.sh) provides a shell
function that maps host project paths into the container's `/workspace` mount:

```bash
cat docs/examples/pi-host-function.sh >> ~/.bashrc.local
source ~/.bashrc.local
```

The default mapping is:

```text
~/repos              -> /workspace
~/repos/monika       -> /workspace/monika
~/repos/other-repo   -> /workspace/other-repo
anything else        -> /workspace/monika
```

Override the host root with `MONIKA_HOST_WORKSPACE` and the fallback container
path with `MONIKA_CONTAINER_DEFAULT_CWD`.

## AgentLogs

The image includes a pinned AgentLogs CLI and Pi `/upload` command. Uploads are
manual; sessions are never sent automatically.

Authenticate through the dedicated persistent home:

```bash
docker exec -it monika agentlogs-monika login <agentlogs-hostname>
docker exec -it monika agentlogs-monika status
```

For non-interactive configuration, set `AGENTLOGS_SERVER_URL` and
`AGENTLOGS_AUTH_TOKEN` in runtime-owned secrets. Inside Pi, upload the current or a
selected session with:

```text
/upload
/upload <session-id-or-path>
```

Historical Pi sessions may be imported into memstore explicitly:

```bash
docker exec monika node /workspace/monika/scripts/import-sessions.mjs
```

Use `MONIKA_IMPORT_TAGS` to override the default `historical-import` tag.

## Updating a deployment

Manual Compose recreation can terminate active Pi work. Production updates should
use the admission-aware contract: the host acquires the forum's expiring robot-work fence (which pauses/waits Pi sync
and checks durable dispatch intent), then retains agentd drain through replacement. When both application images change,
the host replaces Monika alone, cancels and proves the restored drain healthy, renews Forum admission, and only then
replaces Forum; this preserves the template's healthy-agentd startup dependency without creating a circular Compose wait.
The forum admission and agentd drain are cancelled on completion or abort.

Autodeploy remains on `main` when `MONIKA_RELEASE_CHANNEL` is unset. Operators may
opt into coordinated exact-digest stable releases by setting
`MONIKA_RELEASE_CHANNEL=stable` in the host scheduler environment. A Compose `.env`
file does not configure the host script unless its value is explicitly exported.
Stable is usable only after a release publishes the versioned
`stable-manifests.json` asset; there is no fallback to an older release or rolling
`latest`.

Further contracts:

- [`redeployment.md`](redeployment.md) defines what must be idle and how agentd
  drain works;
- [`autodeploy.md`](autodeploy.md) documents `scripts/deploy-if-safe` and the host
  timer model;
- [`backups.md`](backups.md) defines local rollback, off-host recovery, and restore
  fencing;
- [`releases.md`](releases.md) explains `main`, nightly candidates, and stable
  coordinated images.

Do not restart the live Monika container from an active Pi session. Prepare the
change and let the operator reconnect after a safe recreation.

## Temporary Chat settings

Choose the site fallback under **Admin → Chat Settings**. Configure project
vocabulary under **Admin → Forums**; neither is seeded. The forum model catalog
uses `CODEX_FORUM_AGENT_MODEL` for the site default. Check the resolved Compose
value, not just the forum env file. Temporary sessions enable auto-compaction
without changing the global Pi configuration.

The Monika service accepts `MONIKA_CHAT_RETENTION_DAYS` (positive number, default
`7`, measured from last send) and `MONIKA_CHAT_TITLE_MODEL` (optional
`provider/model` for suggested thread titles). With no override, agentd looks for a
small available model on the default provider; if unavailable or unsuccessful it
uses the opening line. Title generation sends a bounded text excerpt when requesting
promotion. Choose an authorized provider. Existing Compose installations can copy
these environment entries from `compose.yaml.example`; no new volume is needed.

Keep Pi sync enabled for promotion. Deploy coordinated Forum and Monika versions;
older discovery implementations may not recognize the temporary exclusion. Before
downgrading, protect the temporary namespace from legacy scanners. Consider backup
retention separately: the normal sessions mount includes temporary chats.
See [Temporary Monika Chat](forum.md#temporary-monika-chat) for user semantics.
