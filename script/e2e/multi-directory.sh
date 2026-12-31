#!/usr/bin/env bash
# Multi-directory e2e gate: a session is visible only in its exact
# directory; stats --all-sessions is the explicit admin view; a symlinked
# spelling sees the same set as the real path. Runs the built binary with an
# isolated home and no model credentials, so it cannot call a model.
#
# Usage:
#   TMPDIR=/path/under/build-worktrees/tmp script/e2e/multi-directory.sh
#   HORDECODE_BIN=/path/to/old/hordecode script/e2e/multi-directory.sh   # red check
#
# Exit 0 = gate green. The first failing assertion prints "FAIL <name>" and
# exits 1, so a red run names the admission it broke.

set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
BIN=${HORDECODE_BIN:-$REPO/packages/opencode/dist/hordecode-linux-x64/bin/hordecode}
TMPDIR=${TMPDIR:-$(cd "$REPO/.." && pwd)/build-worktrees/tmp}
case "$TMPDIR" in
  /tmp | /tmp/*)
    echo "refusing TMPDIR=$TMPDIR: use a directory under build-worktrees/tmp" >&2
    exit 2
    ;;
esac
mkdir -p "$TMPDIR"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 2; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }
command -v git >/dev/null || { echo "git is required" >&2; exit 2; }
[ -x "$BIN" ] || { echo "binary not found or not executable: $BIN" >&2; exit 2; }

SCRATCH=$(mktemp -d "$TMPDIR/multi-directory-e2e.XXXXXX")
SERVER_PID=
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [ "${E2E_KEEP:-0}" = "1" ]; then
    echo "scratch kept: $SCRATCH" >&2
    return
  fi
  rm -rf "$SCRATCH"
}
trap cleanup EXIT

export HOME="$SCRATCH/home"
export HORDECODE_HOME="$SCRATCH/home"
export XDG_CONFIG_HOME="$SCRATCH/xdg-config"
export XDG_DATA_HOME="$SCRATCH/xdg-data"
export XDG_CACHE_HOME="$SCRATCH/xdg-cache"
export XDG_STATE_HOME="$SCRATCH/xdg-state"
export HORDECODE_CONFIG="$SCRATCH/config.json"
# The server asks for a login; a throwaway password for this run only.
export HORDECODE_SERVER_USERNAME=e2e
export HORDECODE_SERVER_PASSWORD="e2e-$$-$RANDOM"
export HORDECODE_DISABLE_AUTOUPDATE=1
export HORDECODE_DISABLE_EXTERNAL_SKILLS=1
export TMPDIR="$SCRATCH/tmp"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$TMPDIR"

# No provider credentials exist under the isolated home; disable anything that
# could start a model turn on its own.
printf '%s\n' '{"autoupdate":false,"formatter":false,"lsp":false,"snapshot":false,"agent":{"title":{"disable":true}}}' >"$HORDECODE_CONFIG"

A="$SCRATCH/git-a"
B="$SCRATCH/plain-b"
L="$SCRATCH/link-a"
mkdir -p "$A" "$B"
printf 'a\n' >"$A/README.md"
git -C "$A" init -q
git -C "$A" add README.md
git -C "$A" -c user.name=e2e -c user.email=e2e@local commit -qm init
ln -s "$A" "$L"

PASS=0
pass() {
  PASS=$((PASS + 1))
  echo "PASS $1"
}
fail() {
  echo "FAIL $1" >&2
  exit 1
}

PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
BASE="http://127.0.0.1:$PORT"
(cd "$SCRATCH" && exec "$BIN" serve --hostname 127.0.0.1 --port "$PORT") >"$SCRATCH/serve.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 100); do
  grep -q "listening on http" "$SCRATCH/serve.log" 2>/dev/null && break
  kill -0 "$SERVER_PID" 2>/dev/null || { cat "$SCRATCH/serve.log" >&2; fail "serve start"; }
  sleep 0.1
done
grep -q "listening on http" "$SCRATCH/serve.log" || { cat "$SCRATCH/serve.log" >&2; fail "serve ready"; }

api() { curl -u "$HORDECODE_SERVER_USERNAME:$HORDECODE_SERVER_PASSWORD" "$@"; }
create() {
  api -fsS -X POST "$BASE/session" \
    -H "x-opencode-directory: $1" \
    -H "content-type: application/json" \
    -d "{\"title\":\"$2\"}" | jq -r '.id'
}
list_ids() {
  api -fsS "$BASE/session" -H "x-opencode-directory: $1" | jq -r '.[].id' | sort
}
history_ids() {
  api -fsS -X POST "$BASE/sync/history" \
    -H "x-opencode-directory: $1" \
    -H "content-type: application/json" \
    -d '{}' | jq -r '.[].aggregate_id' | sort -u
}
status() {
  api -sS -o /dev/null -w '%{http_code}' "$BASE/session/$2" -H "x-opencode-directory: $1"
}
contains() { printf '%s\n' "$1" | grep -qx "$2"; }

A_ID=$(create "$A" dir-a)
B_ID=$(create "$B" dir-b)
L_ID=$(create "$L" link-a)
[ -n "$A_ID" ] && [ -n "$B_ID" ] && [ -n "$L_ID" ] || fail "session create returned no id"

# 1. list: each directory sees only its own sessions.
LIST_A=$(list_ids "$A")
contains "$LIST_A" "$A_ID" || fail "list A contains A session"
contains "$LIST_A" "$L_ID" || fail "list A contains symlink-created session"
contains "$LIST_A" "$B_ID" && fail "list A leaked B session $B_ID"
pass "list A is isolated"

LIST_B=$(list_ids "$B")
contains "$LIST_B" "$B_ID" || fail "list B contains B session"
contains "$LIST_B" "$A_ID" && fail "list B leaked A session $A_ID"
pass "list B is isolated"

LIST_L=$(list_ids "$L")
[ "$LIST_L" = "$LIST_A" ] || fail "symlink list differs from real path"
pass "symlink list equals real path"

# 2. get by id: a foreign id is not found.
[ "$(status "$A" "$A_ID")" = "200" ] || fail "get A session in A"
[ "$(status "$A" "$B_ID")" = "404" ] || fail "get B session in A returned $(status "$A" "$B_ID"), want 404"
[ "$(status "$B" "$B_ID")" = "200" ] || fail "get B session in B"
pass "get by id is isolated"

# 3. CLI list JSON has the same boundary.
CLI_A=$(cd "$A" && "$BIN" session list --format json 2>/dev/null | jq -r '.[].id' | sort)
CLI_B=$(cd "$B" && "$BIN" session list --format json 2>/dev/null | jq -r '.[].id' | sort)
[ "$CLI_A" = "$LIST_A" ] || fail "CLI session list A differs from HTTP list A"
[ "$CLI_B" = "$LIST_B" ] || fail "CLI session list B differs from HTTP list B"
pass "CLI session list matches the HTTP boundary"

# 4. export: a foreign exact id is not found; the owner exports.
EXPORT_A=$(cd "$A" && "$BIN" export "$A_ID" 2>/dev/null)
[ "$(printf '%s' "$EXPORT_A" | jq -r '.info.id')" = "$A_ID" ] || fail "export A in A"
if (cd "$A" && "$BIN" export "$B_ID" >"$SCRATCH/foreign-export.out" 2>"$SCRATCH/foreign-export.err"); then
  fail "export B in A succeeded"
fi
grep -q "Session not found" "$SCRATCH/foreign-export.err" || fail "export B in A has no not-found message"
(cd "$B" && "$BIN" export "$B_ID" >"$SCRATCH/b-export.json" 2>/dev/null)
[ "$(jq -r '.info.id' "$SCRATCH/b-export.json")" = "$B_ID" ] || fail "export B in B"
pass "export is isolated"

# 5. import: an export whose id lives in another directory is refused.
if (cd "$A" && "$BIN" import "$SCRATCH/b-export.json" >"$SCRATCH/import.out" 2>"$SCRATCH/import.err"); then
  fail "import B export in A succeeded"
fi
grep -q "already exists in another directory" "$SCRATCH/import.err" || fail "import guard message missing"
pass "foreign import refused"

# 6. stats: default scope is the directory; --all-sessions is the admin view.
stats_count() {
  (cd "$1" && shift && "$BIN" stats "$@" 2>/dev/null) |
    sed -n 's/.*Sessions[^0-9]*\([0-9][0-9,]*\).*/\1/p' | tr -d , | head -1
}
[ "$(stats_count "$A")" = "2" ] || fail "stats A = $(stats_count "$A"), want 2"
[ "$(stats_count "$B")" = "1" ] || fail "stats B = $(stats_count "$B"), want 1"
[ "$(stats_count "$L")" = "2" ] || fail "stats symlink = $(stats_count "$L"), want 2"
[ "$(stats_count "$A" --all-sessions)" = "3" ] || fail "stats --all-sessions A = $(stats_count "$A" --all-sessions), want 3"
pass "stats default and admin scope"

# 7. /sync/history: only the instance directory's aggregates.
HIST_A=$(history_ids "$A")
contains "$HIST_A" "$A_ID" || fail "history A contains A aggregate"
contains "$HIST_A" "$B_ID" && fail "history A leaked B aggregate $B_ID"
HIST_B=$(history_ids "$B")
contains "$HIST_B" "$B_ID" || fail "history B contains B aggregate"
contains "$HIST_B" "$A_ID" && fail "history B leaked A aggregate $A_ID"
[ "$(history_ids "$L")" = "$HIST_A" ] || fail "symlink history differs from real path"
pass "sync history is isolated"

echo "MULTI-DIRECTORY E2E PASS ($PASS assertions, $("$BIN" --version 2>/dev/null | head -1))"
