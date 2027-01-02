# codex-forum

Forum frontend and projection service for Monika's canonical Pi sessions. The service keeps discussion, forum metadata,
robot presentation state, and adapter events in one place while all agent execution and memory remain behind `agentd` in
the Monika container.

![Codex topic view](docs/screenshots/product-topic-codex-tall-1600.png)

## What it is

Codex Forum is a vBulletin-style forum UI + API. In this repository, one topic projects one canonical Pi JSONL session;
forum posts and SQLite metadata are not a second conversation authority. Forums act like folders with optional
pre-prompts that shape the agent context. The server tracks forums, topics, posts, identities, projection links, robot
state, and tool runs; adapters map external events into topics; and the UI renders the live agent trace and moderation
controls.

Key capabilities:

- **Canonical Pi session projection**: each topic maps to one durable Pi session with forum posts, attachments, and
  robot activity projected around it.
- **Private Notepad**: each browser-session account has an owner-only reverse-chronological note feed with unified
  autosaved capture drafts, tags, search, pinning, and hard expiration/deletion. Notes are forum-native account data,
  not topics or Pi sessions.
- **Unified User Files and attachments**: owner-scoped content blobs are SHA-256 deduplicated across an account's
  standalone uploads and human-authored post attachments. Logical post associations retain opaque compatible URLs and
  deletion tombstones; arbitrary robot-output filesystem paths are never a public attachment surface.
- **Canonical admin Trace**: admins get a three-card live preview and a complete reasoning/tool workspace; every
  non-admin sees only final posts, public-safe topic lineage, and a neutral in-progress placeholder. Robot diagnostics,
  canonical Pi identifiers, JSONL paths, working directories, and import details remain in the Admin Workspace.
- **Forums as folders**: organize workspaces with category + pre-prompt defaults per forum.
- **Adapters as first-class citizens**: Discord/Matrix/Slack/web surfaces share the same contracts.
- **API-first + CLI ready**: OpenAPI spec, Postman collection, and CLI command shapes are included.
- **Admin + automation**: deployment hooks, tamper plugins, persona prompts, and rate limits are designed in.

## Screenshot

> Screenshot is generated via Playwright using the live instance, with demo content injected in the DOM for a clean
> marketing preview. See `scripts/capture-screenshots.mjs`.

## Architecture at a glance

```
apps/
  codex-forum/        # Vue 3 UI (RoboBB theme)
packages/
  core/               # Domain entities + events + service interfaces
  contracts/          # DTOs, HTTP contracts, pagination, errors
  adapters/           # Surface adapter interfaces (Discord/Matrix/Slack/Web)
  server/             # Fastify server, auth, storage, routes, ECHS bridge
  cli/                # CLI command shapes
```

### Core domain

- Forums, topics, posts, identities, and events live in `packages/core`.
- Event envelopes describe forum/topic/post lifecycle (`forum.created`, `topic.created`, `post.edited`, etc.).
- Surface adapter contracts live in `packages/adapters` and define inbound/outbound event mapping.

### Server/runtime

- Fastify server in `packages/server` with SQLite storage and optional Redis stream bus.
- Robot orchestration is handled by the Monika Pi bridge, which calls `agentd` over HTTP/SSE and reconciles canonical Pi
  provenance into forum state. Ambiguous disconnect/markerless-5xx outages retain the exact durable dispatch ID,
  generation, origin, and ordered contributors indefinitely, retrying deterministically after roughly 30s, 60s, 2m, then
  at a 5m cap. Agentd failures explicitly marked `dispatch_acceptance: "not_accepted"` are lifecycle outcomes; only an
  additional `dispatch_retry: "safe"` marker schedules exact-identity automatic retry (used while agentd drains). Other
  marked and definite setup failures are terminal/manual regardless of status. A failed current-generation post dispatch
  can be retried by its author or an admin; superseded/abandoned work cannot be resurrected. Claims and outcomes append
  immutable attempt-audit rows; the mutable dispatch error is not the diagnostic source of truth. Ordinary durable
  post-dispatch creation also supplies that identity as agentd `creation_id` with `durable_session: true`, so a lost
  create response reopens the same anchored session. Non-dispatch operations never manufacture a missing canonical link;
  they may repair one only from a currently loaded conversation carrying canonical session ID and path.
- Admin post dispatch status includes the first attempt. It distinguishes confirmed memory retrieval from waiting for
  runtime confirmation and retains the attempt history and retry schedule. The optional `retrievingMemory` flag is
  transient, never a durable acceptance marker. See `../../docs/forum.md` for timing and fallback behavior.
- A canonical utterance is channel-neutral. One agent run may persist zero, one, or several ordered assistant messages;
  Pi's internal `agent_settled` is idle-only, and agentd maps it (including its cancellation flag) to wire
  `turn_completed`; neither asks the forum to publish a raw aggregate.
- Provenance v1 preserves legacy forum post identity. V2 adds the durable ordered contributor set and normalized origin.
  Same-origin events can group; retries retain that original order and never absorb a different origin.
- Live SSE and background sync share one deterministic projection/handoff service, including outbound tamper, default
  persona, parent/follow-up metadata, attachment dedupe, crash recovery, and exactly-once Pi-message claiming.
- Discord/Matrix adapters are best effort beyond the local transaction boundary. Forum SQLite cannot turn a remote send
  or acknowledgement into canonical Pi settlement.
- Deployment admission is an authenticated, operation-scoped expiring fence. It pauses/waits Pi sync, checks global
  current-generation durable dispatch work, lets a new eligible dispatch revoke preparation, and returns retryable 503
  after acquisition before any eligible post transaction can become visible. Explicit dispatch clears `silent` and
  creates its outbox row atomically.
- Feature flags (auth, rate limiting, search, Redis stream bus) are toggled via env vars.
- Shutdown closes SSE admission and all three browser stream families in Fastify `preClose`, while normal finite
  requests drain. Durable producers, maintenance, cancellation, and projection work are joined before SQLite closes. The
  60-second watchdog is a hard deadline: it force-closes transports and exits nonzero immediately. Because Fastify may
  enter `onClose` while an untracked finite HTTP handler remains pending after that force-close, the fallback neither
  tears down SQLite nor reports durable cleanup success. It does not shorten the deployment's 10-minute Compose grace.

### Web UI

- The reply model selector is topic-aware: existing-topic composers default to that topic's current robot model and reasoning setting, while new-topic composers retain the last successfully used model and reasoning preference. Viewing a topic does not change the new-topic preference.
- The header separates account navigation from forum navigation: the welcome strip owns personal pages, authentication
  actions, and theme selection, while the primary navbar owns forum, admin, chat, developer, and API destinations.
  Account links remain a single horizontally scrollable row on narrow viewports; forum links use the mobile menu.
- Topic view exposes live reasoning + tool runs and supports inline moderation. Admins also receive a dedicated,
  topic-scoped dispatch projection: delayed or failed work is anchored beneath its source post with retry time, attempt
  count, and expandable bounded history. The endpoint and errors are server-authorized and unavailable to non-admins;
  polling runs only while unsettled dispatch work exists and is completion-scheduled/visibility-aware. The latest-item
  pager control targets the active response placeholder while a reply is in progress, including its tentative next page,
  and otherwise retains the canonical numbered permalink for the latest settled post. Explicit delayed `follow_up`
  subagent continuations render beneath their origin with a **Follow-up** badge; `awaited` work stays part of the
  claiming parent synthesis and `silent` work creates no public continuation.
- Completed `mermaid` fences render all built-in Mermaid diagram types in an isolated, website-themed sandbox with
  source access and sanitized SVG open/download actions.
- Developer Portal provides API documentation for logged-in users and API key + impersonation token management for
  admins.

### Theme-safe component styling

Reusable UI surfaces use the semantic tokens defined by `apps/codex-forum/src/styles/theme.css`, such as
`--bg-surface-alt`, `--bg-surface-hover`, `--text-primary`, `--text-disabled`, `--border-strong`, and `--status-info`.
Component styles must not introduce fallback colors for an undefined token: a fallback can silently combine one theme's
inherited text with an unrelated hard-coded background. The component token-contract test rejects unresolved custom
properties, while computed-style browser coverage verifies new floating and modal surfaces across every registered
non-system theme. Theme-specific selectors remain appropriate for intentional ornamentation, not ordinary contrast or
surface colors.

## Quick start (local)

> Production and CI use Node.js 26 LTS and pnpm 11.21.0. The package minimum
> remains Node 22.14+ (Node-API 10, required by better-sqlite3 13).
> Node 26 no longer bundles Corepack; bootstrap the pinned version below.

```bash
npm install --global corepack@0.36.0
corepack enable
corepack prepare pnpm@11.21.0 --activate
pnpm install
```

### Run server + UI

Option A: Docker (recommended)

```bash
# Build and start the application
CODEX_FORUM_BASE_URL=http://localhost:4310 \
  docker compose up -d
```

Each architecture-native image build validates that the production deployment can load Sharp and libvips and complete a
JPEG transform. The forum runtime smoke repeats that transform against the final image.

Option B: Local dev

```bash
# Server (Fastify)
cd packages/server
pnpm dev

# UI (Vite)
cd apps/codex-forum
pnpm dev
```

Defaults:

- API server: `http://localhost:4310`
- UI dev server: `http://localhost:5173`
- API base URL env: `CODEX_FORUM_BASE_URL`

## Message Templates

Users can keep private, account-level Message Templates and insert them into quick reply, full reply, and new-thread
drafts. Templates support optional categories, reply/new-thread applicability, optional new-thread titles, and all-forum
or exact-forum scope. Administrators maintain a separate system template library. Selection inserts literal editable
text; it never submits or changes robot options.

Manage personal templates at `/profile/message-templates` and system templates in the Admin Panel. See
`docs/CURL_EXAMPLES.md` and the OpenAPI document for APIs.

## Post formatting and code fences

The **User Files** page is cursor-paginated through `GET /user-files/page`, defaults to standalone uploads, and can also
show all files or post attachments only. The original `GET /user-files` array response remains available for existing
REST and SDK consumers and lists the standalone library. New standalone uploads are private and expire after one month
by default, with the same retention presets as Notepad; existing uploads are grandfathered as private/never. Owners can
choose private, members, or public access, reset retention, follow post-association permalinks, remove standalone
custody, or detach one post association. Private owner-library listing and mutation reject impersonation credentials;
private downloads do not treat impersonation as owner authority. Members visibility is tenant-scoped when the owner has
a tenant. Post visibility is evaluated live and any visible active association grants access. Bytes are reclaimed by
restart-safe garbage collection only after standalone custody and every post association are gone; pending paths removed
by expiry or topic deletion use the same durable retry loop.

Post bodies and previews support Markdown and legacy BBCode. Each visible post footer provides **Copy**, which writes
the exact stored forum source to the clipboard without trimming or converting it; this deliberately preserves Markdown,
legacy BBCode, whitespace, code fences, and persona wrappers. Separately uploaded attachments and post metadata are not
added to the copied source. The action remains available in locked topics and to any viewer authorized to read the post.

Fenced Markdown code blocks accept backtick or tilde fences of three or more markers. To display a fenced block inside
another code block, make the outer fence longer than every run of the same marker in its content—for example, use four
backticks around text containing triple-backtick fences. The composer Code button calculates this delimiter length from
the selection automatically. Unclosed fences extend to the current end of input, so partial robot responses remain
literal and use the same deterministic renderer as completed posts. Code contents are HTML-escaped and bypass Markdown,
BBCode, and typographic-ligature processing.

A completed fence whose first info-string token is `mermaid` is progressively enhanced into a website-themed diagram.
The full Mermaid package supplies all built-in diagram grammars. Diagrams render in permissionless sandbox frames,
retain a source disclosure and failure fallback, and provide sanitized SVG open/download actions. Forum rendering limits
apply without rejecting or rewriting stored post source. Author-controlled Mermaid initialization/configuration is
blocked while normal diagram syntax and `accTitle`/`accDescr` remain available. See `docs/MERMAID.md` for supported
surfaces, limits, security boundaries, export behavior, and upgrade validation.

## Forum-managed secrets

`/secrets` is a browser-session-only write-only credential-management surface. Secret values go to the configured authenticated backend (agentd by default, or [credentiald](../credentiald/README.md)) for AES-256-GCM custody. Forum SQLite stores only ownership and redacted metadata. List/detail/admin responses never return plaintext, and API-key or impersonation authentication is rejected. Users can create, replace, disable, and delete their own secrets; administrators can inspect metadata and manage any stored secret without reading its value. Expiration and disabled state prevent future broker operations. With credentiald, browser administrators can separately grant general runtime access to their own credentials in Admin → Secrets, edit aliases and descriptions, review checkout activity and revoke access without replacing the value. This releases plaintext to trusted runtime programs, not the browser; it is not scoped to a topic. See [general access](../credentiald/README.md#general-access).

**Admin → Secrets** (`/admin?section=secrets`, also `/admin/secrets`) separates shared agent connections from personal records. The personal list includes all owners for admins; adding a secret there creates a record for the signed-in admin. Replacing a secret preserves its owner and disabled state. Expiration times use the browser’s local time.

With credentiald, choose **Connect** or **Replace** beside a provider in **Agent connections**. All trusted runtime sessions can use that connection. **Remove** deletes the local connection, not the provider credential. Revoke tokens separately. If a change cannot be confirmed, refresh before retrying. See [enrollment and verification](../credentiald/README.md#agent-operations).


Topic pages keep a single Quick Reply composer in the account's selected inline or viewport-bottom docked style. The
style remains fixed for that topic view: there are no temporary Keep visible or Undock controls. A docked composer can
still be expanded for writing or collapsed to a compact bar without remounting the editor, pausing autosave, clearing
attachments, or changing publication behavior. Quote scrolls to and focuses an inline composer, expands a collapsed
dock, or focuses an expanded dock. The collapsed bar reports draft save and conflict status. Model, reasoning level, and
Pi context remain visible whenever the composer is expanded because they describe the operational state of the next
robot dispatch. **Options** discloses only templates, attachment selection, auto-compact, and the full-editor link in
their normal composer order; the editor, draft status, selected files, upload recovery, robot-mode notices, fences, and
Post/Steer action also remain visible. Successful submissions hide Options. A successful ordinary Post collapses a
docked composer so the topic and live trace regain the viewport; a successful Steer leaves it expanded for iterative
guidance. Failed or partially completed submissions retain the current presentation and recovery controls. Expanded
docks use one scrolling middle between a fixed header and full-width action footer. At 600px wide or narrower the dock
uses the safe-area-aware mobile drawer geometry.

Private **Quick Reply on desktop** and **Quick Reply on mobile** preferences are managed independently in User CP with
**Inline** and **Docked** choices and are persisted atomically by `PATCH /me/preferences/quick-reply`. The product
defaults are Inline on desktop and Docked on mobile; mobile means the compact viewport at 600px wide or narrower. A
Docked preference opens each eligible topic with the dock collapsed. The applicable preference is resolved once when a
topic opens and is not reapplied during browser resize, orientation change, authentication refresh, or draft hydration,
so layout never changes underneath an active draft. Authentication and matching base-topic metadata resolve before the
composer is revealed, but the composer does not wait for posts, attachments, robot/session enrichment, or the admin-only
Trace projection; those continue loading independently while race-safe draft hydration permits immediate typing. The
preferences are returned only from authenticated self APIs—not public profiles. Expanded docks reserve enough topic
space to keep the final content and scroll-to-top control unobscured.

## Private autosaved drafts

Authenticated browser users receive private server-side autosave for quick replies, full replies, new threads, and the
Notepad capture composer. Reply composers share one draft per account/topic; new threads may have multiple ID-addressed
drafts; Notepad has one account-wide capture draft. Forum publication drafts contain only literal title/body text, while
the Notepad draft also retains structured tags and its expiration preset. Drafts never retain attachments,
model/reasoning, robot settings, or preview state, and expire 30 days after their last material edit. Opening or saving
identical content does not renew retention. Publishing atomically consumes the exact saved revision; ordinary navigation
preserves it. A successfully published composer resets its consumed revision before accepting the next draft. Explicit
discard and deletion from **My Drafts** require the forum's accessible confirmation dialog before permanently deleting
the saved revision.

Ordinary autosave scheduling runs only while the composer document is visible and focused. When it loses visibility or
window focus, the client stops that scheduling and immediately attempts one final revision-checked save. When the
document becomes visible and focused again (including after a back/forward-cache restore), it reconciles with the server
before resuming: an unchanged local editor adopts the latest saved draft automatically, while unsaved local text is
preserved and shown as a conflict if the saved revision changed elsewhere. Posting remains unavailable until initial
draft loading finishes, and editor mutations are frozen while publication is in flight. Browser lifecycle events and
networks cannot guarantee a final request after a crash or forced process termination, so the normal debounced autosave
and server-side optimistic revision checks remain the durability and conflict-safety boundaries.

`/profile/drafts` lists only the signed-in user's drafts. Draft endpoints reject API keys and impersonation tokens, have
no administrator browsing surface, use `Cache-Control: no-store`, and never project draft content into posts, search,
streams, webhooks, analytics, Pi sessions, or agentd. Direct database/backup operators remain inside the trusted
infrastructure boundary. Selected browser files are tab-local and are not backed up with drafts. Draft endpoints use
`401` for missing authentication, `403` for unsupported credentials or destination access, `404` for missing/foreign
IDs, and `409` for stale optimistic revisions.

## Private Notepad

`/notepad` is a browser-session-only private capture surface. The composer appears above a reverse-chronological feed
and uses the unified draft service; publishing atomically consumes the exact Notepad draft revision. Notes support
optional titles, normalized structured tags, owner-scoped text search, clickable frequency-sorted tag filters, one
pinned note per account, copy, explicit revision-checked editing, and permanent deletion. Note previews and saved bodies
use the same sanitized Markdown/BBCode presentation and sandboxed Mermaid enhancement as ordinary forum content; note
titles remain plain text. Pinned notes are shown once above the ordinary feed and retain their chosen expiration.

New notes default to 30-day expiration and may instead use 1 day, 1 week, 2 weeks, 6 months, 1 year, or never. Editing
keeps the existing absolute expiration unless the user explicitly chooses a new preset, which is calculated from the
successful edit time. A one-minute server cleanup hard-deletes due notes and tag rows; read APIs do not hide notes
before that transaction succeeds, and already-open browser snapshots remain stale until an ordinary refresh. Deletion
creates no tombstone. Live deletion cannot promise immediate erasure from SQLite free pages, WAL files, or retained
backups.

Notepad routes use owner-qualified repository queries, `Cache-Control: no-store`, and generic `404` responses for
foreign IDs. They reject API keys and impersonation tokens and provide no administrator browsing surface. Notepad
content never enters ordinary posts/topics, recent activity, public profiles, global forum search, analytics, streams,
notifications, webhooks, Pi sessions, agentd, or memstore. Plaintext notes remain readable to trusted database/backup
operators; the UI states that they are not end-to-end encrypted.

Entries carry a versioned `content_format` (`plaintext-v1` initially) so a future additive format can store an opaque
per-entry ciphertext envelope. Services must not assume every future payload is searchable prose. Future encrypted notes
will need explicit client key management, metadata/search decisions, and a disclosure boundary before decrypted text is
copied into canonical agent context.

## Admin analytics

Administrators can open `/admin/analytics` to inspect privacy-safe canonical Pi usage, tool reliability, normalized
error clusters, parent-observed subagent wait time, delegation outcomes, model-vendor usage, and forum-native
distinctive vocabulary. The forum authorizes and scopes the request, then asks agentd for aggregate runtime metrics over
allowlisted linked Pi sessions. Forum SQLite is used only for vocabulary derived from visible post bodies; no analytics
tables, memstore access, or model calls are added. Filters are bookmarkable, calendar buckets disclose partial periods,
charts support pointer/keyboard/touch inspection, and complete aggregates remain available through sortable paginated
semantic tables. Coverage and freshness are shown explicitly. See `../../docs/forum.md` for formulas, UX states, and
privacy boundaries.

## API + integrations

The API is designed for automation and external adapters:

### Topic-list pagination

`GET /forums/:forumId/topics` accepts a bounded cursor request using `limit` and
an opaque `cursor` returned by the previous response:

```text
GET /api/forums/:forumId/topics?limit=50
GET /api/forums/:forumId/topics?limit=50&cursor=<nextCursor>
```

The server is authoritative for limits and visibility. Ordinary callers are
capped at 100 topics per request; administrators are capped at 500. There is no
unlimited interactive request. Responses include `hasMore` and `nextCursor`.
The ordering is newest activity first, with topic ID as a deterministic
tie-breaker. Sticky topics are included in each bounded response and do not
consume the normal-topic cursor window.

The legacy `page`/`pageSize` parameters remain supported for compatibility, but
new clients should use cursor pagination. Topic-list pagination is independent
of `/search`: search has its own bounded result contract and does not use topic
list cursors.

- OpenAPI spec: `docs/openapi.json` (also `GET /api/openapi.json` with authenticated read access) — **manual reference
  only**; the contracts in `packages/contracts/src/schemas.ts` are the canonical API boundary.
- Postman collection: `docs/postman/codex-forum.postman_collection.json` (also `GET /api/postman/collection.json` with
  authenticated read access)
- cURL quickstarts: `docs/CURL_EXAMPLES.md`

Example: list forums

```bash
export CODEX_FORUM_BASE_URL="https://www.vmonika.com"
curl -sS "$CODEX_FORUM_BASE_URL/api/forums" | jq
```

Example: create a topic

```bash
# Create an API key in the authenticated Developer Portal first.
export CODEX_FORUM_API_KEY="cfk_..."
export FORUM_ID="..."

curl -sS \
  -H "Authorization: Bearer $CODEX_FORUM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"title":"API topic","body":"Created via curl."}' \
  "$CODEX_FORUM_BASE_URL/api/forums/$FORUM_ID/topics"
```

## Configuration

Key env vars (see `packages/server/src/runtimeConfig.ts` for the full list):

| Variable                                   | Purpose                                                                                                                            | Default                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `CODEX_FORUM_PORT`                         | API server port                                                                                                                    | `4310`                           |
| `CODEX_FORUM_DB`                           | SQLite database path                                                                                                               | `/var/lib/codex-forum/data.db`   |
| `CODEX_FORUM_BASE_URL`                     | Public base URL                                                                                                                    | `http://localhost:4310`          |
| `CODEX_FORUM_API_PREFIX`                   | API route prefix                                                                                                                   | `/api`                           |
| `CODEX_FORUM_CORS_ORIGINS`                 | Allowed CORS origins (comma-separated)                                                                                             | unset (allow all)                |
| `CODEX_FORUM_BOOTSTRAP_ADMIN_USERNAME`     | Bootstrap admin username                                                                                                           | unset                            |
| `CODEX_FORUM_BOOTSTRAP_ADMIN_PASSWORD`     | Bootstrap admin password                                                                                                           | unset                            |
| `CODEX_FORUM_BOOTSTRAP_ADMIN_DISPLAY_NAME` | Bootstrap admin display name                                                                                                       | `Admin`                          |
| `CODEX_FORUM_UPLOADS_DIR`                  | Unified file blob, attachment, staging, and avatar storage root                                                                    | `/mnt/storage/forum-attachments` |
| `CODEX_FORUM_INTERNAL_API_TOKEN`           | Shared secret required for internal agent pending-attachment uploads; send as `x-internal-token` or `Authorization: Bearer ...`    | unset                            |
| `CODEX_FORUM_DEPLOY_TOKEN`                 | Shared secret required for `/deploy/quiescence` and `/deploy/admission/*`; send as `x-deploy-token` or `Authorization: Bearer ...` | unset                            |
| `CODEX_FORUM_REDIS_STREAM_BUS`             | Redis stream bus toggle                                                                                                            | `0`                              |
| `CODEX_FORUM_ENABLE_AUTH`                  | Auth toggle                                                                                                                        | `0`                              |
| `CODEX_FORUM_REGISTRATION_MODE`            | Self-registration policy: `disabled`, `invite-only`, or `public`                                                                   | `disabled`                       |
| `CODEX_FORUM_PASSWORD_LOGIN_ENABLED`       | Enable password login and all password credential creation/change paths                                                            | `1`                              |
| `CODEX_FORUM_WEBAUTHN_RP_ID`               | Optional WebAuthn RP ID override (defaults to exact base URL hostname)                                                             | unset                            |
| `CODEX_FORUM_WEBAUTHN_RP_NAME`             | WebAuthn relying-party display name                                                                                                | `Monika Forum`                   |
| `CODEX_FORUM_ENABLE_RATE_LIMITING`         | Route-specific rate limit toggle for auth/write/search endpoints; safe authenticated reads are not globally throttled              | `0`                              |
| `CODEX_FORUM_TRUST_PROXY`                  | Fastify trusted proxy setting (`0`, `true`, or an explicit trusted proxy IP/CIDR list) for deployments behind Cloudflare Tunnel/reverse proxy | `0`                              |
| `CODEX_FORUM_ENABLE_SEARCH`                | Search toggle                                                                                                                      | `0`                              |
| `CODEX_FORUM_SEARCH_ACCESS`                | Search access when enabled: `public` or `members`                                                                                | `public`                         |
| `MONIKA_AGENTD_BASE_URL`                   | Internal Monika agentd URL                                                                                                         | unset                            |
| `CODEX_FORUM_AGENT_BACKEND`                | Agent backend selector; Monika deployment uses `monika-pi`                                                                         | unset                            |
| `CODEX_FORUM_AGENT_MODEL`                  | Default Pi model                                                                                                                   | `codex/gpt-6.3-astra`              |
| `CODEX_FORUM_ECHS_BASE_URL`                | Legacy/generic ECHS compatibility backend; not used by the Monika deployment                                                       | unset                            |

`CODEX_FORUM_SEARCH_ACCESS=members` fails startup if authentication is disabled; this prevents a deployment from advertising
an unusable members-only boundary.

`CODEX_FORUM_ENABLE_AUTH=1` does not open registration by itself. Set `CODEX_FORUM_REGISTRATION_MODE=invite-only` to
allow invite-code signup, or `public` to allow the legacy public/passwordless registration flow. Internet-facing
deployments should keep the default `disabled` mode unless account creation is deliberately open.

Browser login uses an opaque HttpOnly same-origin cookie, not a bearer/refresh token. Unsafe cookie-authenticated
requests require the exact `CODEX_FORUM_BASE_URL` origin; API keys and impersonation tokens remain explicit bearer
automation credentials. Passkeys use exact origin/RP validation, discoverable credentials, and required user
verification. Before setting `CODEX_FORUM_PASSWORD_LOGIN_ENABLED=0`, enroll an admin passkey; startup otherwise fails
closed. See `docs/DEPLOYMENT.md` for enrollment and legacy external-identity migration procedure.

Search is visibility-aware when `CODEX_FORUM_ENABLE_SEARCH=1`: unauthenticated callers only search public-visible
forums, authenticated members can also search members-only forums, and admin-only results require admin visibility.
Set `CODEX_FORUM_SEARCH_ACCESS=members` to require authentication for the search endpoint and hide global search from
guests; this requires `CODEX_FORUM_ENABLE_AUTH=1`. Forum pages search the current forum by default; the UI can opt into
searching all visible forums. Public and members-only search should be paired with
`CODEX_FORUM_ENABLE_RATE_LIMITING=1` so the route-specific search limiter is active.

When `CODEX_FORUM_ENABLE_RATE_LIMITING=1`, limits are route-specific rather than global. Password and passkey login,
registration, topic creation, replies, and search are limited; normal authenticated read routes are not globally
throttled. Authenticated rate-limit buckets use the forum identity for browser sessions and the token id for API
keys/impersonation tokens; anonymous buckets use `request.ip`. Set `CODEX_FORUM_TRUST_PROXY` only when the forum origin
is private behind a trusted reverse proxy or Cloudflare Tunnel, and use the proxy's explicit IP/CIDR network rather than
a numeric hop count. Forwarded client IP headers cannot be trusted from direct public traffic.

Public `/healthz` and `/api/healthz` responses are intentionally minimal liveness checks. Minimal `/readyz` and
`/api/readyz` return only `{ok}` and HTTP 503 unless the selected Monika Pi backend is reachable, healthy, and
undrained; the standalone Compose deployment uses readiness for container health. Operational deploy diagnostics are
available through `/api/deploy/quiescence`; race-safe host deployment uses `POST /api/deploy/admission/acquire` and
`/cancel`. All require `CODEX_FORUM_DEPLOY_TOKEN`, while `/api/models` requires an authenticated forum user.

For full deployment guidance, see `docs/DEPLOYMENT.md`.

## Development notes

- The repo is intentionally interface-first: most packages define types and boundaries so the system can evolve safely.
- The Admin Panel is available under `/admin`. Its responsive section navigation is URL-backed with
  `/admin?section=<section>` links (the Forums section uses canonical `/admin`), and unknown section values fall back to
  Forums. Admin section data is loaded on demand; wide management tables scroll inside their labelled table regions
  rather than widening the page. Logged-in users can access the Developer Portal under `/developers`, API docs under
  `/docs/api`, legacy member rooms under `/rooms`, and [temporary Monika Chat](../../docs/forum.md#temporary-monika-chat) under `/chat`. Choose the fallback in Admin → Chat Settings and edit matching terms in Admin → Forums.
- The UI and browser SDK use same-origin first-party cookie sessions for JSON, uploads, and EventSource. API keys and
  impersonation tokens are bearer credentials for automation; bearer-authenticated SSE requires a caller-provided
  authorization-capable EventSource transport and never uses query-string credentials.
- Manual **Compact and recover** is an admin-only durable request projection: the forum returns `202 Accepted`, resumes
  pending or interrupted requests after restart, and exposes state across reloads. Agentd owns the idle/expected-leaf
  claim and Pi settlement; the forum creates a recovery checkpoint only after canonical compaction succeeds. A failed
  checkpoint dispatch can be retried independently without repeating compaction. The mobile dialog is dynamic-viewport
  bounded and internally scrollable.
- **Handoff** starts a newly authored continuation: the administrator reviews a generated draft, may change its forum,
  cwd, model, and reasoning, and confirmation creates and dispatches the destination's opening prompt.
- The reusable **Branch** menu separates two different Pi branch operations. **Duplicate current thread** is admin-only
  and idle-only: it creates an independent topic and canonical child at the exact current leaf, with no new prompt,
  model turn, or post dispatch. The child stays in the same forum/cwd, inherits only robot mode and automatic-compaction
  policy, and receives faithful copies of the complete active projection, remapped grouped-contributor provenance,
  threading/follow-up/silent flags, and independently verified attachments. Incomplete or divergent projection fails
  closed. Its durable browser/forum/agentd operation ID survives ambiguous responses and reloads; unresolved child
  creation becomes visible manual review while parent writes and all other branch/compaction operations remain fenced.
- **Fork from an earlier message** is an admin-only, idle-only native Pi branch operation. The administrator selects an
  eligible forum-numbered user post, edits the replay, and receives a new topic containing independent copies of the
  inherited active-branch posts and attachments plus a non-numbered fork boundary. Opening the responsive dialog
  refreshes the linked canonical session and repairs v2 contributor metadata before listing boundaries. Agentd returns
  canonical eligible user-entry IDs and the optimistic leaf in one snapshot; the forum intersects them with its
  complete-prefix, singleton-provenance, deletion, and inherited-history requirements. The selected turn's later
  completion is intentionally irrelevant because before-user extraction discards that turn; grouped prompts and the
  first-user special case remain excluded. Export or snapshot failures are shown as unavailable rather than as a false
  empty list. Agentd preserves the parent runtime, canonical dispatch generation, and crash-safe child quarantine; the
  forum resumes pending operations after reload and keeps ambiguous recovery fenced for operator review. V1 creation
  remains in the same forum and cwd; finalized parent and child topics move independently. Unlike Duplicate, Fork adds
  an edited opening prompt and dispatches its first model turn.
- Canonical parent-session automatic compaction is a default-off, admin-controlled topic setting. The forum persists the
  policy and sends it to agentd; Pi performs native threshold and overflow-retry compaction. Automatic compaction
  creates maintenance events but never the manual recovery-checkpoint post. Direct Pi CLI and disposable child policies
  remain independent. Agentd restores the topic setting on cold and cached opens. Unrecovered generation limits appear
  as operational errors, not extra posts. Live truncation details record whether automatic compaction was enabled;
  early stops offer admins manual recovery. See `../../docs/forum.md`.

## Testing

```bash
pnpm test
```

Playwright E2E tests live under `apps/codex-forum/e2e`.

## Deployment

- Canonical Monika host: `https://www.vmonika.com`
- Repository-root Docker Compose is the primary deployment path. See `docs/DEPLOYMENT.md` for forum authentication and
  network details.

## License

Copyright (c) 2026 Irrigate Collective.

Except for the separately identified components in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), the Monika Forum
service is licensed under the [GNU Affero General Public License version 3 or later](LICENSE).
