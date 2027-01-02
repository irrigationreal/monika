# credentiald

The standalone service implements the Forum secret management protocol. The
Forum retains ownership and metadata in its own database. This is a custody
backend. Management never returns stored values. The separate operations token
allows managed operations and plaintext checkout of explicitly granted secrets. See the
[checkout-local custody requirements](#checkout-local-custody) before changing deployments.

## Disposable tests

From the checkout root with Node 26 and Docker:

```sh
node --test services/credentiald/*.test.mjs
docker build -f services/credentiald/Containerfile -t credentiald:test services/credentiald
tests/smoke/credentiald.sh credentiald:test
```

## Storage and management contract

The container runs as `node`. Supply a private writable `/data` directory and
read-only `/keys/root` (base64 of 32 random bytes) and `/keys/management`
(independent high-entropy service token, at least 32 characters). Keep these
outside all agent-visible paths, including aliases via workspace mounts. Never
commit them. The root is not a Forum or Pi credential. Back up its recovery
copy separately. Do not regenerate it on restart.

Commands are arguments to the entrypoint:

- `init` creates a fresh SQLite schema and encrypted key check; never run this
  to repair a missing volume. Normal startup refuses an absent database.
- `import` reads `/legacy/secrets.json` and `/legacy/key` (the old base64
  encryption key, not a dotenv file) from read-only mounts. Use stopped writers
  and an empty initialized destination. Records retain IDs, expiration and
  disabled state. The transaction rolls back on any invalid record and refuses
  a second import after commit. Remove the legacy mounts before serving.
- `verify` checks database integrity and authenticates every record, including
  disabled or expired entries. A restore drill needs the matching Forum metadata
  snapshot too. Verification does not contact any provider.
- `serve` (default) listens on port 7730; use only a private network. Health is
  `GET /healthz`. Management uses bearer authentication; no plaintext GET.

For a disposable Forum set `MONIKA_CREDENTIALD_BASE_URL=http://credentiald:7730`
and `MONIKA_CREDENTIALD_MANAGEMENT_TOKEN` in **Forum only**. Configure neither
for the existing agentd backend. A partial configuration stops startup and
transport errors never trigger a second write to agentd. Never roll back by
simply unsetting both options after new writes: the old database is stale.

`compose.credentiald.yaml` is a second Compose file for a disposable stack.
Set `MONIKA_CREDENTIALD_HOME` to an absolute isolated directory containing
`data/` (writable by container UID 1000 by default; override MONIKA_CREDENTIALD_UID and MONIKA_CREDENTIALD_GID for private host storage), `keys/` as above, and a `forum.env`
containing only `MONIKA_CREDENTIALD_MANAGEMENT_TOKEN` matching `keys/management`.
The overlay adds an internal custody network shared with Forum only; the
base deployment does not opt in. The deployment script includes the overlay
when `MONIKA_DEPLOY_CREDENTIALD=1`. **External data is not covered by the
existing checkout-only backup.** Do not use this layout for production until
capture, coordinated restore and host-side recovery have been rehearsed.

### Checkout-local custody

`scripts/prepare-credentiald SNAPSHOT NEW_DIRECTORY LOCAL_IMAGE` expects only
an offline Forum `data.db` plus its matching WAL/SHM, and, if legacy records
exist, `secrets.json` and `key` as described above. Never use the live database.
The tool builds a private sibling directory, checks records against Forum IDs,
owner references, names, tags, expiry and disabled state, and publishes only a
new directory. It neither updates Compose nor starts a service. Preserve the
original snapshot and remove transient copies from private staging after use.

The checkout-local layout is different from the external development path:
`runtime/credentiald` travels with the checkout recovery unit. When its
`enabled` marker exists, `deploy-if-safe` loads `compose.credentiald-checkout.yaml`
then `compose.credentiald.yaml`. Do not use plain Compose commands that omit
these overlays after migration. The checkout overlay assumes the only workspace
alias is `/workspace/monika/runtime`, masks it in both clients and disables
legacy agentd custody. Check for other mounts, alternate paths and stale
legacy key material before any production activation. The overlay is not a
sandbox against a host administrator. Install the host backup integration and
verify an isolated restore before rollout. Do not activate through the base Compose file alone.

Migration is an offline operator task, not a scheduler action. Hold automated
updates, stop ingress and writers, and verify a separate recovery copy before
moving data. Start with the matching checkout and all three images. Remove
legacy key and store access from the runtime, protect rollback material, and
apply the overlays in the order above. Only create `runtime/credentiald/enabled`
after checking service health, both clients, workspace masking and an isolated
[restore](../../docs/backups.md#credential-custody). A directory without that
marker blocks automatic deployment. After new writes, recover the matching
Forum and credential store together; the legacy store is no longer current.

## Agent operations

The checkout overlay binds only `keys/operations` to the runtime, not the root or
management credential. Socket access is private to the Compose networks.
The runtime has standing authority over all enrolled connections. No per-user
or per-session isolation is implied; do not enable this for untrusted workloads.
Only explicit [general grants](#general-access) release personal secret values. Agent connection
history records requests, not proof of provider success. Revoke at the provider
as well; in-flight requests and issued certificates may outlive local removal.

In a browser admin session, open **Admin → Secrets** (`/admin?section=secrets` or
`/admin/secrets`). Under **Agent connections**, select **Connect** for an empty
slot or **Replace** to overwrite it. Personal secrets below are not connections.
One account per provider, one signing subkey and one SSH CA are supported.
Private key files must be unencrypted and no larger than 128 KiB. **Remove**
only disconnects the runtime. **Recent requests** shows up to 50 entries in
local time; verify access with an appropriate operation after saving.

Use a minimally scoped token and actual account login. GitHub uses
`github.com`; Forgejo defaults to `git.irrigate.cc` (set `CREDENTIALD_FORGEJO_HOST`
on both clients and broker for another deployment). Import only an armored,
unattended signing **subkey** export with its full fingerprint, never a primary
secret key. SSH accepts a dedicated OpenSSH user CA, not a login key. Only hosts
already configured to trust that CA and principal can use these certificates.

Use `monika-access` from the trusted runtime shell, not the relocated host:

```sh
monika-access list
printf '%s\n' 'Commit message' | monika-access commit
monika-access push topic
monika-access fetch main
printf '%s\n' '{"action":"prs"}' | monika-access forge
printf '%s\n' '{"kind":"github","repo":"owner/project","action":"pr","number":42}' | monika-access forge
monika-access ssh user@trusted-host
```

`commit` signs a staged SHA-1 commit with the configured Monika identity.
`push` publishes HEAD without force and `fetch` updates an origin tracking ref;
these commands use an ephemeral loopback Git smart HTTP bridge, never an
upstream token in the checkout. No LFS or submodule credential support. Forge
actions are `repo`, `prs`, `issues`, `pr`, `create` (title/head/base/body),
`edit`, `comment`, `checks` (full SHA in `sha`), `ci-checks` (GitHub),
`ci-statuses` (both: full `sha`, optional `page` 1–20), `ci-run` (run ID in
`number`; no logs or event payload) and `merge` (number and expected
`sha`, squash). Check provider results and repository rules. Do not retry an
ambiguous mutation without reconciling it. `ssh` uses strict known hosts and a
five-minute certificate, not agent forwarding. The existing Pi relocation
transport does not automatically adopt this CA.
See [CI monitoring](../../docs/ci-wait.md) for required read permissions and wait semantics.

For a trusted remote working tree use explicit SSH target and absolute path
with an independently reviewed parent and staged tree (`git rev-parse HEAD`,
`git write-tree`). No permanent credential or helper is copied to that host:

```sh
printf '%s\n' 'Commit message' | monika-access remote host /repo commit "$parent" "$tree"
monika-access remote host /repo push "$new_head" git@github.com:owner/project.git
monika-access remote host /repo fetch "$new_head" git@github.com:owner/project.git
```

Remote commit uses Git plumbing with a compare-and-swap branch update. Use only
for an ordinary single-parent commit, not merges, rebases or projects requiring
local commit hooks. Remote transfer uses a temporary bare repository in the
runtime and the checked-out branch. It needs disk space for history and existing
SSH access with verified host keys. These are CLI operations, not Pi SDK tools;
locked workers must not change execution targets.

## General access

Use this for applications that need a password or token directly. Unlike a
managed connection, **general access gives every program in the trusted
runtime the ability to obtain plaintext**. It is not restricted by user,
forum, topic, tool, destination or HTTP method. Use a provider-scoped token;
writing “read only” in the description does not enforce that restriction.
Keep signing keys and managed tokens out of general access. There is no
automatic forwarding to SSH targets or fallback to old credential files.

### Enroll and rotate

The first open of a pre-grant database (including `verify`) upgrades its schema
transactionally. Use a writable recovery copy, not an immutable backup. Verification
authenticates encrypted grant metadata and checks references and alias indexes.
Do not run older writers against an upgraded database.

1. Deploy matching images with the checkout overlay. The legacy agentd
   backend and a management-only installation cannot perform checkout.
2. In **Admin → Secrets**, create a personal secret or use one you own.
   New and migrated records start private. As a browser administrator, grant
   general access separately without re-entering the value. Choose a unique
   alias (lowercase ASCII letter followed by up to 63 lowercase letters,
   digits, hyphens or underscores) and a description of at most 512 characters.
   Both are visible to runtime programs. Never put credentials in either.
3. Check discovery from the runtime and verify with a harmless provider
   operation. Discovery proves availability, not provider acceptance.
4. Replace the value on the same record to rotate without changing its grant.
   Disable or expiry blocks checkout but does not remove the grant; restoring
   availability restores access. Revoke to remove the grant without deleting
   the secret. Delete removes both. Avoid reusing an alias for another account:
   existing scripts reference the alias, not the record ID.

Revocation stops future checkouts, not running programs, copies or active
provider sessions. Revoke at the provider if necessary. Review grants before
changing admin roles; grants are standing runtime authority, not browser
sessions. Recent checkout history records issuance, not child execution or
provider success. One invocation can request multiple credentials.

### Use from the runtime

```sh
monika-access secrets list
monika-access secrets describe pool-operator
monika-access run --env OPERATOR_KEY=pool-operator -- python3 inspect-pool.py
monika-access run --stdin zoho-mail -- python3 /workspace/email-audit/audit.py inventory
monika-access run --quiet --file TOKEN_PATH=service-token --env API_ID=service-id -- ./client
```

The programs above are examples, not bundled clients. Python 3 and its standard
library are available in the runtime. `--stdin` supplies the value without an
extra newline, `--env` sets a child environment variable, and `--file` sets one
to the path of a private temporary file. Prefer stdin when possible. Use
trusted local programs, not shells that expand credentials into arguments.
The program talks directly to the provider, including uploads and writes.

Use `--quiet` when you do not need child output. Otherwise the wrapper filters
known values from stdout and stderr as a precaution, **not a sandbox**. Do not
rely on it for transformed values, binary fidelity, partial disclosures,
third-party logs, files, subprocesses or network traffic. Environment variables
may be inherited or inspected. Abrupt termination such as SIGKILL can leave
files behind. Don't print credentials to diagnose failures.

### Protocol boundary

Forum uses management authentication for `GET /v1/grants` and
`PUT`/`DELETE /v1/grants/:id`. Only the operations channel can discover
available aliases (`GET /v1/ops/secrets`) and request a value
(`POST /v1/ops/checkout` with an alias). The latter response contains plaintext.
Keep this HTTP channel on the isolated trusted network; never expose it through
public ingress, record response bodies or include them in traces. Grants live
in the credential database; back up and [restore](../../docs/backups.md#credential-custody)
it together with Forum metadata.
