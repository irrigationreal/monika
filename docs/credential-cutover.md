# Stanza: first credentiald activation

This is a **host maintenance window**, not a command to run inside Monika.
Do not restart a live agent to install its own credentials. The default two-service
installation remains supported until explicitly migrated. Keep writes and
public ingress off until the operator accepts the new store.

## Before the window

1. Merge and deploy [Shadowsea #60](https://github.com/tymasconfederation/shadowsea/pull/60)
   using the normal host rollout. Verify the installed backup and redeploy
   modules support `runtime/credentiald/enabled`. Until that marker exists they
   retain the original behavior. Verify a recent independent recovery copy,
   including the current Forum database and legacy key. Check disk headroom
   for the capsule, images and two private copies of Forum SQLite.
2. Hold `monika-redeploy.timer` and let any service run finish. Do not let an
   older scheduler apply the new images independently. Merge the runtime PR,
   wait for all three main image jobs and deliberately fast-forward the clean
   live `main` checkout to the release commit. Keep `main` unchanged through
   activation. Check GHCR visibility and the required credentiald branch check.
3. Inspect the local ignored Compose file without printing interpolated secret
   values. Confirm service names `monika`/`forum`, containers `monika` and
   `monika-forum`, `runtime/forum/data.db`, `runtime/data/secrets.json`,
   and the workspace parent mounted only at `/workspace`. Do not proceed if
   there is an unmasked alias of `runtime`, a Docker socket mount, or an
   unexpected volume, key source or network. The image operator tokens and
   custody root must not be placed in `runtime/secrets` or `runtime/data`.
4. Record the running image IDs and current checkout SHA for rollback. Close
   CLI sessions and disable external writers. From the host stop only the
   public tunnel (`docker compose --profile public-ingress stop cloudflared`).
   Keep an independent SSH session open. Run as the deployment user with the
   same deploy token supplied by the scheduler; never paste it into chat or
   pass it on a command line. Leave `MONIKA_PUBLIC_INGRESS` unset.

## Activation

After checking the above conditions, from `/home/monika/repos/monika`:

```sh
MONIKA_CUTOVER_ACK=offline-recovery-verified scripts/deploy-if-safe --activate-credentiald
```

This explicit path refuses a different checkout, an active scheduler/tunnel,
an existing destination or unmatched OCI revisions. It pulls and resolves the
three images before draining. It acquires Forum admission, drains agentd,
backs up, renews ownership, stops both writers, prepares an encrypted store
from stopped copies and checks each record against Forum metadata. It retains
the original ciphertext as `runtime/credentiald/legacy.json` if present. It
then starts credentiald, Monika and Forum in that order, tests both clients
and the workspace masks, and writes `enabled` last. It does not enroll the
operator's signing keys, authenticate to external providers, or reopen ingress.

A deferral (75) before writer shutdown means resolve the blocker, not force a
restart. On any failure **after** stopping a writer, inspect state before doing
anything else. Do not blindly rerun, enable timers or use plain `compose up`.

## Acceptance and rollback

- Verify all three health checks, Forum login through a private connection,
  existing topics, memory, and administrative connection listing. Verify a
  fresh backup and isolated restore as in [backups.md](backups.md), including
  `verify` and `reconcile`. Keep an independent protected recovery root.
- Before any new writes, rollback means stopping the new services and restoring
  the complete pre-migration capsule, matching images, checkout and old local
  configuration. Clear any restored drain through the normal host procedure.
  Move the failed installation outside all agent-visible paths first. After
  new writes, do **not** point clients back to the old database: preserve the
  new unit and reconcile or recover from a matching post-cutover capture.
- After acceptance, enable `monika-redeploy.timer` and trigger the normal
  `monika-redeploy.service` once. It restores the managed public ingress and
  uses both overlays on every subsequent run. Verify `/readyz`, the public
  endpoint and a subsequent no-op deploy. Do not invoke base-only Compose for
  an enabled installation. Keep legacy recovery material protected and retire
  stale credentials only after confirming recovery and replacement access.
- Enroll connections in Admin → Secrets, separately from personal records.
  Use a disposable private repository to confirm the correct account, verified
  signature, branch transfer, PR and checks before ordinary development. Test
  certificate-based SSH to an opted-in host before changing any legacy SSH
  configuration. See [operations](../services/credentiald/README.md).
