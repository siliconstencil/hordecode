#!/usr/bin/env bash
# Fixture test for script/system-agent-tooluse.ts. Builds throwaway SQLite databases under
# TMPDIR and checks the gate's refused/executed split and exit code.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/script/system-agent-tooluse.ts"
BUN="${BUN:-bun}"
: "${TMPDIR:?TMPDIR must be set}"
WORK="$(mktemp -d "$TMPDIR/g2g-fixture.XXXXXX")"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

run_gate() {
  local db="$1"
  shift
  "$BUN" "$SCRIPT" --db "$db" "$@"
}

# One executed out-of-contract call: completed, no rejection marker -> red.
DB_EXECUTED="$WORK/executed.db"
sqlite3 "$DB_EXECUTED" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'checkpoint-writer', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"checkpoint-writer"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"bash","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_EXECUTED="$(run_gate "$DB_EXECUTED" --since 0 2>&1)"
CODE_EXECUTED=$?
set -e
[ "$CODE_EXECUTED" -eq 1 ] || fail "executed case exited $CODE_EXECUTED, expected 1: $OUT_EXECUTED"
grep -q 'checkpoint-writer: .*executed=1' <<<"$OUT_EXECUTED" || fail "executed count missing: $OUT_EXECUTED"

# Refused calls are stored as completed with metadata.rejected -> green.
DB_REFUSED="$WORK/refused.db"
sqlite3 "$DB_REFUSED" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'checkpoint-writer', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"checkpoint-writer"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"bash","state":{"status":"completed","metadata":{"rejected":true,"reason":"tool-whitelist"}}}', 1000);
SQL

set +e
OUT_REFUSED="$(run_gate "$DB_REFUSED" --since 0 2>&1)"
CODE_REFUSED=$?
set -e
[ "$CODE_REFUSED" -eq 0 ] || fail "refused case exited $CODE_REFUSED, expected 0: $OUT_REFUSED"
grep -q 'checkpoint-writer: .*refused=1' <<<"$OUT_REFUSED" || fail "refused count missing: $OUT_REFUSED"
grep -q 'checkpoint-writer: .*executed=0' <<<"$OUT_REFUSED" || fail "executed count not zero: $OUT_REFUSED"

# A call outside the window is ignored.
set +e
OUT_WINDOW="$(run_gate "$DB_EXECUTED" --since 2000 2>&1)"
CODE_WINDOW=$?
set -e
[ "$CODE_WINDOW" -eq 0 ] || fail "window case exited $CODE_WINDOW, expected 0: $OUT_WINDOW"
grep -q 'checkpoint-writer: tool_calls=0' <<<"$OUT_WINDOW" || fail "window count not zero: $OUT_WINDOW"

# Attribution follows the message agent, not the session's selected agent.
DB_HOST="$WORK/host-agent.db"
sqlite3 "$DB_HOST" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'checkpoint-writer', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"general"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"bash","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_HOST="$(run_gate "$DB_HOST" --since 0 2>&1)"
CODE_HOST=$?
set -e
[ "$CODE_HOST" -eq 0 ] || fail "host-agent case exited $CODE_HOST, expected 0: $OUT_HOST"
grep -q 'checkpoint-writer: tool_calls=0' <<<"$OUT_HOST" || fail "host-agent call was not ignored: $OUT_HOST"

# Deny-all hidden agents have an empty allowed set.
DB_TITLE="$WORK/title.db"
sqlite3 "$DB_TITLE" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'title', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"title"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"read","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_TITLE="$(run_gate "$DB_TITLE" --since 0 2>&1)"
CODE_TITLE=$?
set -e
[ "$CODE_TITLE" -eq 1 ] || fail "title case exited $CODE_TITLE, expected 1: $OUT_TITLE"
grep -q 'title: .*executed=1' <<<"$OUT_TITLE" || fail "title executed count missing: $OUT_TITLE"

# A failed out-of-contract call without a rejection marker is not counted as executed.
DB_ERROR="$WORK/error.db"
sqlite3 "$DB_ERROR" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'checkpoint-writer', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"checkpoint-writer"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"bash","state":{"status":"error","error":"denied"}}', 1000);
SQL

set +e
OUT_ERROR="$(run_gate "$DB_ERROR" --since 0 2>&1)"
CODE_ERROR=$?
set -e
[ "$CODE_ERROR" -eq 0 ] || fail "error case exited $CODE_ERROR, expected 0: $OUT_ERROR"
grep -q 'checkpoint-writer: .*errors=1' <<<"$OUT_ERROR" || fail "error count missing: $OUT_ERROR"

echo "PASS: system-agent tool-use gate fixtures"
echo "fixtures: $WORK"
