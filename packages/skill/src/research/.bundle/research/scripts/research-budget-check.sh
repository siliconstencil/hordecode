#!/usr/bin/env bash
# research-budget-check.sh -- mechanical enforcement of conf/phase-budgets.conf (research skill bundle)
# Until now phase-budgets.conf was documentation only -- nothing read it. This script closes
# that gap the same way harness-gate.sh closed the equivalent gap for harness (2026-07-31).
#
# Two checks:
#   1. Phase-level: findings/<run-id>/<phase>.evidence word count vs phase-budgets.conf cap.
#   2. Manifest phase budgets: findings/<run-id>/manifest.yaml `budgets:` entries
#      (`<PHASE>: <N>min / <N>K tokens`) vs the matching `<phase>.evidence` word count.
#
# Usage: ./research-budget-check.sh <run-id> [phase]
#   phase omitted -> check all phases that have an evidence file.
# Exit 0 = all checks within budget. Exit 1 = at least one over budget (does not delete anything,
# just reports -- budget overrun is a signal to compress/refocus, not an automatic failure of the
# phase itself; research-gate.sh's own content checks remain the hard pass/fail gate).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIPELINE_DIR="$(dirname "${SCRIPT_DIR}")"
CONF_FILE="${PIPELINE_DIR}/conf/phase-budgets.conf"

RUN_ID="${1:?Usage: research-budget-check.sh <run-id> [phase]}"
PHASE_FILTER="${2:-}"
FINDINGS_DIR="findings/${RUN_ID}"
MANIFEST="${FINDINGS_DIR}/manifest.yaml"

if [[ ! -f "${CONF_FILE}" ]]; then
  echo "ERROR: budget conf not found: ${CONF_FILE}" >&2
  exit 2
fi

OVER_BUDGET=0

echo "=== Phase-level budgets (${CONF_FILE}) ==="
while read -r PHASE TIME_MIN TOKEN_MAX; do
  [[ "${PHASE}" =~ ^#.*$ || -z "${PHASE}" ]] && continue
  [[ -n "${PHASE_FILTER}" && "${PHASE}" != "${PHASE_FILTER}" ]] && continue
  EVIDENCE_FILE="${FINDINGS_DIR}/${PHASE}.evidence"
  if [[ ! -f "${EVIDENCE_FILE}" ]]; then
    continue  # phase hasn't run yet -- not a budget violation, just nothing to check
  fi
  WORDS=$(wc -w < "${EVIDENCE_FILE}")
  if [[ ${WORDS} -gt ${TOKEN_MAX} ]]; then
    echo "OVER BUDGET: ${PHASE} -- ${WORDS} words > ${TOKEN_MAX} cap (${EVIDENCE_FILE})" >&2
    OVER_BUDGET=1
  else
    echo "OK: ${PHASE} -- ${WORDS}/${TOKEN_MAX} words"
  fi
done < "${CONF_FILE}"

if [[ -f "${MANIFEST}" ]]; then
  echo
  echo "=== Manifest phase budgets (${MANIFEST}) ==="
  IN_BUDGETS=0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    if [[ "${line}" =~ ^budgets:[[:space:]]*$ ]]; then
      IN_BUDGETS=1
      continue
    fi
    if [[ ${IN_BUDGETS} -eq 1 && ! "${line}" =~ ^[[:space:]] ]]; then
      IN_BUDGETS=0
    fi
    if [[ ${IN_BUDGETS} -eq 1 && "${line}" =~ ^[[:space:]]+([A-Za-z_]+):[[:space:]]*[0-9]+min[[:space:]]*/[[:space:]]*([0-9]+)K[[:space:]]+tokens[[:space:]]*$ ]]; then
      PHASE_LOWER="$(printf '%s' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]')"
      [[ -n "${PHASE_FILTER}" && "${PHASE_LOWER}" != "${PHASE_FILTER}" ]] && continue
      CAP=$(( 10#${BASH_REMATCH[2]} * 1000 ))
      EVFILE="${FINDINGS_DIR}/${PHASE_LOWER}.evidence"
      if [[ ! -f "${EVFILE}" ]]; then
        echo "SKIP: ${PHASE_LOWER} -- no ${PHASE_LOWER}.evidence yet"
        continue
      fi
      WORDS=$(wc -w < "${EVFILE}")
      if [[ ${WORDS} -gt ${CAP} ]]; then
        echo "OVER BUDGET: ${PHASE_LOWER} -- ${WORDS} words > ${CAP} cap (manifest ${MANIFEST})" >&2
        OVER_BUDGET=1
      else
        echo "OK: ${PHASE_LOWER} -- ${WORDS}/${CAP} words (manifest)"
      fi
    fi
  done < "${MANIFEST}"
fi

echo
if [[ "${OVER_BUDGET}" -eq 1 ]]; then
  echo "RESULT: one or more phases exceeded budget -- compress before SYNTHESIZE, don't just proceed." >&2
  exit 1
fi
echo "RESULT: all checked phases within budget"
exit 0
