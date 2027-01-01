# credentiald (development preview)

The standalone service implements the Forum secret management protocol. The
Forum retains ownership and metadata in its own database. This is a custody
backend, not an API for reading plaintext. No Pi operational access yet.
Do not migrate production or enable automatic deployment of this preview.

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
