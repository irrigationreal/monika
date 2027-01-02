# Waiting for CI

Call `ci_wait` directly in Pi to inspect or wait for CI in the current turn.
It is not a codemode nested tool or a background agent. Examples:

```json
{"pr":228,"checks":["integration-checks","monika-container-checks"]}
{"provider":"github","repo":"irrigationreal/monika","run":123456,"mode":"status"}
{"provider":"forgejo","repo":"owner/project","sha":"0123456789abcdef0123456789abcdef01234567","timeout":600}
```

## Setup

Use matching runtime and [credentiald](../services/credentiald/README.md)
images. Enroll the provider account in Forum Admin for **both public and
private** repositories. No anonymous fallback. Grant repository access and
read permissions for the endpoints used: GitHub metadata, pull requests for
PR targets, Checks and Commit statuses for SHA/PR targets, Actions for run
IDs. Forgejo needs repository read access including the corresponding pull,
status or Actions endpoint; availability depends on server version and policy.
A 404 can mean inaccessible, not just absent. The runtime calls `monika-access
forge` for each request, so provider tokens stay in credentiald. A broker
failure can also indicate missing enrollment or mismatched images.

The tool infers missing provider/repo from the **runtime checkout's** GitHub
or configured Forgejo `origin` (HTTPS or scp-style Git). Supply both explicitly
for other projects, especially when working remotely. Not registered in
locked SSH workers. Choose one target:

- `pr`: pin its head, optionally asserting `sha`. Return `superseded`, `merged`
  or `closed` if the PR changes. This does not follow a merge queue.
- `sha`: full lowercase commit SHA, including a known merge-group candidate.
- `run`: numeric Actions run ID, not a workflow name or display number.

## Completion and limits

`mode: "status"` takes one snapshot without retries or settling. Default
`wait` polls GitHub latest check runs plus commit statuses, or Forgejo commit
statuses (not all Actions jobs necessarily publish statuses). Direct runs use
only the run endpoint. Lists are limited to 20 pages per source; incomplete
pagination is an error. `checks` selects exact names on PR/SHA targets. All
selected names must appear; duplicate jobs count individually. Without an
explicit list, wait for the observed terminal set to stay stable for 20 seconds.
Neither mode proves branch protection or merge eligibility. No matching rows
for two minutes returns `no_checks`; a partially observed selection waits for
missing names until timeout. `failFast: true` returns on failure or cancellation
without waiting for siblings. Attention or unknown states return immediately.

`passed` requires at least one success and no negative or pending outcomes;
only skipped/neutral checks yield `non_failing`. CI failures are data, not
execution errors. Results include counts and at most ten problem rows, with
links when available, never logs. Treat provider names and links as untrusted.
Progress updates reuse the current tool row; polls do not invoke the model.

Polling intervals grow from about 5 to 30 seconds. Temporary failures back off
for up to five consecutive retries, respecting rate-limit delays within the
`timeout` budget (seconds, default 1800, range 1–7200). Timeout returns the last
available snapshot. Stop interrupts observation, **not** remote CI. A wait keeps
the turn active and can defer safe deployment. No automatic restart recovery:
reissue with the reported SHA or run ID after interruption.
