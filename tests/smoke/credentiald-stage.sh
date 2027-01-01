#!/usr/bin/env bash
# Exercise stopped-container staging without any host Docker access.
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{runtime/{forum,data},bin,scripts}
export PATH="$root/bin:$PATH"
cat >"$root/bin/docker" <<'SH'
#!/usr/bin/env bash
set -eu
case "$1" in
  inspect) echo "${STATUS:-exited}" ;;
  cp) printf '%s' "$2" >"$3" ;;
  compose) echo '{"services":{"monika":{"environment":{"MONIKA_AGENTD_SECRET_KEY":"synthetic"}}}}' ;;
  *) exit 1 ;;
esac
SH
cat >"$root/scripts/prepare-credentiald" <<'SH'
#!/usr/bin/env bash
set -eu
[[ $(cat "$1/key") == synthetic && $(cat "$1/secrets.json") == monika:/data/secrets.json ]]
[[ -e $1/data.db-wal && -e $1/data.db && $3 == fixture ]]
mkdir "$2"
SH
chmod +x "$root/bin/docker" "$root/scripts/prepare-credentiald"
touch "$root/runtime/forum/data.db-wal" "$root/runtime/data/secrets.json"
if STATUS=running scripts/stage-stanza-credentials "$root" fixture; then exit 1; fi
[[ ! -e $root/runtime/credentiald ]]
scripts/stage-stanza-credentials "$root" fixture
[[ -e $root/runtime/credentiald/legacy.json && ! -e $root/runtime/data/secrets.json ]]
if scripts/stage-stanza-credentials "$root" fixture; then exit 1; fi
echo 'Stopped-writer staging passed'
