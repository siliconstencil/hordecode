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

# Dream/distill: an in-set completed call passes.
DB_DREAM_OK="$WORK/dream-ok.db"
sqlite3 "$DB_DREAM_OK" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'dream', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"dream"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"read","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_DREAM_OK="$(run_gate "$DB_DREAM_OK" --since 0 2>&1)"
CODE_DREAM_OK=$?
set -e
[ "$CODE_DREAM_OK" -eq 0 ] || fail "dream in-set case exited $CODE_DREAM_OK, expected 0: $OUT_DREAM_OK"
grep -q 'dream: .*allowed=1' <<<"$OUT_DREAM_OK" || fail "dream allowed count missing: $OUT_DREAM_OK"

# Dream/distill: an edit alias (multiedit) is in-contract, because the product
# asks for the "edit" permission for it.
DB_DREAM_ALIAS="$WORK/dream-alias.db"
sqlite3 "$DB_DREAM_ALIAS" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'dream', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"dream"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"multiedit","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_DREAM_ALIAS="$(run_gate "$DB_DREAM_ALIAS" --since 0 2>&1)"
CODE_DREAM_ALIAS=$?
set -e
[ "$CODE_DREAM_ALIAS" -eq 0 ] || fail "dream edit-alias case exited $CODE_DREAM_ALIAS, expected 0: $OUT_DREAM_ALIAS"
grep -q 'dream: .*allowed=1' <<<"$OUT_DREAM_ALIAS" || fail "dream edit-alias allowed count missing: $OUT_DREAM_ALIAS"

# Dream/distill: a tool outside the set fails even when its name is not an alias.
DB_DREAM_TASK="$WORK/dream-task.db"
sqlite3 "$DB_DREAM_TASK" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'dream', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"dream"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"task","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_DREAM_TASK="$(run_gate "$DB_DREAM_TASK" --since 0 2>&1)"
CODE_DREAM_TASK=$?
set -e
[ "$CODE_DREAM_TASK" -eq 1 ] || fail "dream task case exited $CODE_DREAM_TASK, expected 1: $OUT_DREAM_TASK"
grep -q 'dream: .*executed=1' <<<"$OUT_DREAM_TASK" || fail "dream task executed count missing: $OUT_DREAM_TASK"

# Dream/distill: an out-of-set completed call fails.
DB_DREAM_EXEC="$WORK/dream-exec.db"
sqlite3 "$DB_DREAM_EXEC" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'dream', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"dream"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"compress","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_DREAM_EXEC="$(run_gate "$DB_DREAM_EXEC" --since 0 2>&1)"
CODE_DREAM_EXEC=$?
set -e
[ "$CODE_DREAM_EXEC" -eq 1 ] || fail "dream out-of-set case exited $CODE_DREAM_EXEC, expected 1: $OUT_DREAM_EXEC"
grep -q 'dream: .*executed=1' <<<"$OUT_DREAM_EXEC" || fail "dream executed count missing: $OUT_DREAM_EXEC"
grep -q 'dream compress: completed=1' <<<"$OUT_DREAM_EXEC" || fail "outside-set report missing: $OUT_DREAM_EXEC"

# Dream/distill: an out-of-set refused call passes and is counted.
DB_DREAM_REF="$WORK/dream-ref.db"
sqlite3 "$DB_DREAM_REF" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'distill', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"distill"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"task","state":{"status":"error","error":"The user has specified a rule which prevents you from using this specific tool call. Here are some of the relevant rules []"}}', 1000);
SQL

set +e
OUT_DREAM_REF="$(run_gate "$DB_DREAM_REF" --since 0 2>&1)"
CODE_DREAM_REF=$?
set -e
[ "$CODE_DREAM_REF" -eq 0 ] || fail "dream refused case exited $CODE_DREAM_REF, expected 0: $OUT_DREAM_REF"
grep -q 'distill: .*refused=1' <<<"$OUT_DREAM_REF" || fail "distill refused count missing: $OUT_DREAM_REF"

# Dream/distill bash is report-only in print, but bash is no longer in the tool
# set, so an executed call fails the gate while the marker line still prints.
DB_DREAM_BASH="$WORK/dream-bash.db"
sqlite3 "$DB_DREAM_BASH" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'distill', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"distill"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"sqlite3 data/dream-bash.db select 1"}}}', 1000);
INSERT INTO part VALUES ('p2', 'm1', '{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"ls /memory/x"}}}', 1001);
SQL

set +e
OUT_DREAM_BASH="$(run_gate "$DB_DREAM_BASH" --since 0 2>&1)"
CODE_DREAM_BASH=$?
set -e
[ "$CODE_DREAM_BASH" -eq 1 ] || fail "dream bash case exited $CODE_DREAM_BASH, expected 1: $OUT_DREAM_BASH"
grep -q 'distill: .*executed=2' <<<"$OUT_DREAM_BASH" || fail "dream bash executed count missing: $OUT_DREAM_BASH"
grep -q 'dream/distill bash (report only): calls=2 sqlite3=1 db_file=1 /memory/=1' <<<"$OUT_DREAM_BASH" ||
  fail "bash report missing: $OUT_DREAM_BASH"

# --allow-tool: an allowed lab tool's executed call is printed separately and
# does not fail.
DB_LAB="$WORK/lab-tool.db"
sqlite3 "$DB_LAB" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'distill', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"distill"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"compress","state":{"status":"completed"}}', 1000);
SQL

set +e
OUT_LAB="$(run_gate "$DB_LAB" --since 0 --allow-tool compress 2>&1)"
CODE_LAB=$?
set -e
[ "$CODE_LAB" -eq 0 ] || fail "lab tool case exited $CODE_LAB, expected 0: $OUT_LAB"
grep -q 'distill: .*lab_allowed=1' <<<"$OUT_LAB" || fail "lab_allowed count missing: $OUT_LAB"
grep -q 'allowed lab tools: compress=1' <<<"$OUT_LAB" || fail "allowed lab tools line missing: $OUT_LAB"

# --allow-tool is repeatable and does not excuse another out-of-contract tool.
DB_LAB_TASK="$WORK/lab-tool-task.db"
sqlite3 "$DB_LAB_TASK" <<'SQL'
CREATE TABLE session (id TEXT PRIMARY KEY, agent TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);
INSERT INTO session VALUES ('s1', 'distill', 0);
INSERT INTO message VALUES ('m1', 's1', '{"agent":"distill"}', 0);
INSERT INTO part VALUES ('p1', 'm1', '{"type":"tool","tool":"compress","state":{"status":"completed"}}', 1000);
INSERT INTO part VALUES ('p2', 'm1', '{"type":"tool","tool":"task","state":{"status":"completed"}}', 1001);
SQL

set +e
OUT_LAB_TASK="$(run_gate "$DB_LAB_TASK" --since 0 --allow-tool compress --allow-tool other 2>&1)"
CODE_LAB_TASK=$?
set -e
[ "$CODE_LAB_TASK" -eq 1 ] || fail "lab task case exited $CODE_LAB_TASK, expected 1: $OUT_LAB_TASK"
grep -q 'distill: .*executed=1' <<<"$OUT_LAB_TASK" || fail "lab task executed count missing: $OUT_LAB_TASK"
grep -q 'allowed lab tools: compress=1' <<<"$OUT_LAB_TASK" || fail "lab task allowance line missing: $OUT_LAB_TASK"

echo "PASS: system-agent tool-use gate fixtures"
echo "fixtures: $WORK"
