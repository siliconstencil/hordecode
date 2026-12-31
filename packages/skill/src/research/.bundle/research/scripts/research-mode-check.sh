#!/usr/bin/env bash
# research-mode-check.sh -- reconcile a run's declared execution mode with the
# session graph after the run.
# Usage: research-mode-check.sh <run-id> <root-session-id>
# Reads findings/<run-id>/manifest.yaml and the session database with sqlite3 -readonly.
# The run id is relative to the directory the script runs in; the DB defaults
# to $HOME/.local/share/hordecode/hordecode.db and can be overridden with
# HORDECODE_DB.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
EXEMPT_FILE="$SCRIPT_DIR/../conf/mode-exempt-agents.conf"

RUN_ID="${1:-}"
ROOT="${2:-}"
# Same data root as the product (core global.ts): HORDECODE_HOME/data, else
# XDG_DATA_HOME/hordecode, else ~/.local/share/hordecode.
DB="${HORDECODE_DB:-${HORDECODE_HOME:+$HORDECODE_HOME/data/hordecode.db}}"
DB="${DB:-${XDG_DATA_HOME:-$HOME/.local/share}/hordecode/hordecode.db}"

if [ -z "$RUN_ID" ] || [ -z "$ROOT" ]; then
  echo "usage: research-mode-check.sh <run-id> <root-session-id>" >&2
  exit 2
fi
case "$RUN_ID" in
  *[!A-Za-z0-9._-]*|"") echo "FAIL: invalid run id: $RUN_ID" >&2; exit 2 ;;
esac
case "$ROOT" in
  ses_*[!A-Za-z0-9_-]*) echo "FAIL: invalid session id: $ROOT" >&2; exit 2 ;;
  ses_?*) ;;
  *) echo "FAIL: invalid session id: $ROOT" >&2; exit 2 ;;
esac

MANIFEST="findings/${RUN_ID}/manifest.yaml"
if [ ! -f "$MANIFEST" ]; then
  echo "FAIL: manifest not found: $MANIFEST (execution_mode, execution_reason, max_subagents are required)"
  exit 1
fi
if [ ! -f "$DB" ]; then
  echo "FAIL: database not found: $DB" >&2
  exit 2
fi

field() {
  awk -v key="$1" 'index($0, key ":") == 1 {
    sub(/^[^:]*:[[:space:]]*/, "")
    gsub(/["\r]/, "")
    sub(/[[:space:]]+$/, "")
    print
    exit
  }' "$MANIFEST"
}

MODE="$(field execution_mode)"
MAX="$(field max_subagents)"
REASON="$(field execution_reason)"

if [ -z "$MODE" ]; then
  echo "FAIL: manifest missing execution_mode (delegate or inline)"
  exit 1
fi
case "$MODE" in
  delegate)
    case "$MAX" in
      [1-5]) ;;
      *) echo "FAIL: max_subagents must be 1..5 for delegate (got '$MAX')"; exit 1 ;;
    esac
    ;;
  inline)
    if [ "$MAX" != "0" ]; then
      echo "FAIL: max_subagents must be 0 for inline (got '$MAX')"
      exit 1
    fi
    ;;
  *)
    echo "FAIL: execution_mode must be delegate or inline (got '$MODE')"
    exit 1
    ;;
esac
if [ -z "$REASON" ]; then
  echo "FAIL: manifest missing execution_reason (one line)"
  exit 1
fi

if [ "$(sqlite3 -readonly "$DB" "SELECT COUNT(*) FROM session WHERE id='$ROOT';")" != "1" ]; then
  echo "FAIL: root session not found: $ROOT" >&2
  exit 1
fi

# The verify/audit exempt set is product data shared with the tests; this file
# is the only definition of it.
if [ ! -f "$EXEMPT_FILE" ]; then
  echo "FAIL: exempt set not found: $EXEMPT_FILE" >&2
  exit 2
fi
EXEMPT_SQL=""
while IFS= read -r line; do
  line="${line%%#*}"
  line="$(printf '%s' "$line" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  [ -z "$line" ] && continue
  case "$line" in
    *[!A-Za-z0-9._-]*) echo "FAIL: invalid agent name in $EXEMPT_FILE: $line" >&2; exit 2 ;;
  esac
  EXEMPT_SQL="${EXEMPT_SQL}'${line}',"
done <"$EXEMPT_FILE"
EXEMPT_SQL="${EXEMPT_SQL%,}"
if [ -z "$EXEMPT_SQL" ]; then
  echo "FAIL: $EXEMPT_FILE lists no exempt agent" >&2
  exit 2
fi

TREE="WITH RECURSIVE t(id) AS (SELECT '$ROOT' UNION ALL SELECT s.id FROM session s JOIN t ON s.parent_id=t.id)"
BASE="$TREE SELECT COUNT(*) FROM session s JOIN t ON s.id=t.id WHERE s.id<>'$ROOT'"
CW="$(sqlite3 -readonly "$DB" "$BASE AND COALESCE(s.agent,'')='checkpoint-writer';")"
GATHER="$(sqlite3 -readonly "$DB" "$BASE AND COALESCE(s.agent,'')<>'checkpoint-writer' AND COALESCE(s.agent,'') NOT IN ($EXEMPT_SQL);")"
VERIFY="$(sqlite3 -readonly "$DB" "$BASE AND COALESCE(s.agent,'')<>'checkpoint-writer' AND COALESCE(s.agent,'') IN ($EXEMPT_SQL);")"

echo "run: $RUN_ID"
echo "root: $ROOT"
echo "declared: mode=$MODE max_subagents=$MAX"
echo "children: $GATHER gather, $VERIFY verify/audit (exempt), $CW checkpoint-writer (excluded)"

if [ "$MODE" = "delegate" ]; then
  if [ "$GATHER" -lt 1 ]; then
    echo "FAIL: delegate requires at least 1 gather child (found 0)"
    exit 1
  fi
  if [ "$GATHER" -gt "$MAX" ]; then
    echo "FAIL: delegate gather children=$GATHER exceeds max_subagents=$MAX"
    exit 1
  fi
else
  if [ "$GATHER" -ne 0 ]; then
    echo "FAIL: inline requires 0 gather children (found $GATHER)"
    exit 1
  fi
fi

echo "PASS: declared mode matches the session graph"
exit 0
