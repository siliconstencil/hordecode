#!/usr/bin/env bash
# research-score.sh -- per-phase scoring for research runs
# Usage: ./research-score.sh <run-id> <phase>
# Output: phase score 0.0-1.0 on stdout (also written to findings/<run-id>/<phase>.score).
#         The per-check breakdown goes to stderr so the caller sees what to improve.
#
# Scores measure the artifact's structure, as scoring-metrics.conf defines it: source table
# rows, claim rows that cite a source, UNCORROBORATED checkboxes, numbered research questions,
# recorded metric keys, URL domain diversity. Each phase is scored on its gate evidence file
# together with the deliverable the phase writes (ask: ask.evidence, scope: brief.md,
# gather: evidence-*.md, verify: verified-evidence.md, filter: filtered-evidence.md,
# synthesize: report.md, decide: decision.md, eval: metrics.md), because the deliverable is
# where the structure lives.
# Vocabulary counts as one bounded check per phase: repeating a word, or appending a block of
# expected words, cannot lift a score past that check's share of the phase.

set -euo pipefail

RUN_ID="${1:?Usage: research-score.sh <run-id> <phase>}"
PHASE="${2:?Usage: research-score.sh <run-id> <phase>}"
FINDINGS_DIR="findings/${RUN_ID}"
EVIDENCE_FILE="${FINDINGS_DIR}/${PHASE}.evidence"
SCORE_FILE="${FINDINGS_DIR}/${PHASE}.score"

if [[ ! -f "${EVIDENCE_FILE}" ]]; then
  echo "ERROR: evidence file not found: ${EVIDENCE_FILE}" >&2
  exit 1
fi

# The scored text: the phase's gate evidence plus its deliverable(s), when present.
case "${PHASE}" in
  scope) DELIVERABLES=("${FINDINGS_DIR}/brief.md") ;;
  plan) DELIVERABLES=("${FINDINGS_DIR}/manifest.yaml") ;;
  gather) DELIVERABLES=("${FINDINGS_DIR}"/evidence-*.md) ;;
  verify) DELIVERABLES=("${FINDINGS_DIR}/verified-evidence.md") ;;
  filter) DELIVERABLES=("${FINDINGS_DIR}/filtered-evidence.md") ;;
  synthesize) DELIVERABLES=("${FINDINGS_DIR}/report.md") ;;
  decide) DELIVERABLES=("${FINDINGS_DIR}/decision.md") ;;
  eval) DELIVERABLES=("${FINDINGS_DIR}/metrics.md") ;;
  *) DELIVERABLES=() ;;
esac
INPUT_FILE="${FINDINGS_DIR}/.score-input.$"
trap 'rm -f "${INPUT_FILE}"' EXIT
cat "${EVIDENCE_FILE}" > "${INPUT_FILE}"
SCORED="${PHASE}.evidence"
for d in "${DELIVERABLES[@]}"; do
  [[ -f "${d}" ]] || continue
  printf '\n' >> "${INPUT_FILE}"
  cat "${d}" >> "${INPUT_FILE}"
  SCORED="${SCORED} + $(basename "${d}")"
done

# ---- helpers ------------------------------------------------------------------------------

# Distinct data rows of the markdown tables under every level-2+ heading matching the regex
# (case-insensitive): the header row and the |---| separator are dropped, a section ends at
# the next heading. Level-1 titles ("# Evidence -- decide") are not sections.
section_rows() {
  awk -v re="$1" '
    BEGIN { IGNORECASE = 1; on = 0; n = 0 }
    /^#+ / { on = ($0 ~ /^##+ / && $0 ~ re) ? 1 : 0; n = 0; next }
    on && /^\|/ { if ($0 ~ /^\|[ :|-]+$/) next; n++; if (n == 1) next; print }
  ' "${INPUT_FILE}" | sort -u
}
count_rows() { section_rows "$1" | grep -c '^|' || true; }

# Numbered or bulleted lines under every level-2+ heading matching the regex.
items_under() {
  awk -v re="$1" '
    BEGIN { IGNORECASE = 1; on = 0 }
    /^#+ / { on = ($0 ~ /^##+ / && $0 ~ re) ? 1 : 0; next }
    on && /^[[:space:]]*([0-9]+\.|[-*]) / { c++ }
    END { print c + 0 }
  ' "${INPUT_FILE}"
}

has() { grep -qiE -- "$1" "${INPUT_FILE}" && echo 1 || echo 0; }

# min(n/d, 1) with two decimals; 0 when d is 0.
capped() {
  local n=$1 d=$2
  if [[ ${d} -eq 0 ]]; then echo 0; return; fi
  awk -v n="${n}" -v d="${d}" 'BEGIN { v = n / d; if (v > 1) v = 1; printf "%.2f", v }'
}

# Share of the given regexes that appear at least once (one bounded vocabulary check).
family() {
  local hit=0 total=0 re
  for re in "$@"; do
    total=$((total + 1))
    grep -qiE -- "${re}" "${INPUT_FILE}" && hit=$((hit + 1))
  done
  capped "${hit}" "${total}"
}

# Claims table: | # | Claim | Source ref | UNCORROBORATED | Conflict |
CLAIMS_ROWS=$(section_rows 'claims')
CLAIMS_TOTAL=$(printf '%s\n' "${CLAIMS_ROWS}" | grep -c '^|' || true)
CLAIMS_SOURCED=$(printf '%s\n' "${CLAIMS_ROWS}" | awk -F'|' '$4 ~ /(S[0-9]|#[0-9]|[Ss]ource|https?:|:[0-9]+|[0-9])/ { c++ } END { print c + 0 }')
CLAIMS_UNCORROBORATED=$(printf '%s\n' "${CLAIMS_ROWS}" | awk -F'|' '$5 ~ /\[x\]/ { c++ } END { print c + 0 }')

URLS=$(grep -oiE 'https?://[^] )>|`"'"'"']+' "${INPUT_FILE}" | sort -u || true)
URL_COUNT=$(printf '%s\n' "${URLS}" | grep -c . || true)
DOMAIN_COUNT=$(printf '%s\n' "${URLS}" | sed -E 's#https?://([^/]+).*#\1#' | sort -u | grep -c . || true)
WORDS=$(wc -w < "${INPUT_FILE}")

CHECKS=()
check() { CHECKS+=("$1=$2"); echo "  ${1}=${2} ${3:-}" >&2; }

claim_source_ratio() {
  if [[ ${CLAIMS_TOTAL} -eq 0 ]]; then echo 0; else capped "${CLAIMS_SOURCED}" "${CLAIMS_TOTAL}"; fi
}

# ---- per-phase checks ----------------------------------------------------------------------

echo "research-score ${PHASE} (${SCORED}):" >&2
case "${PHASE}" in
  ask)
    check question "$(has 'original question|verbatim')" "(verbatim question recorded)"
    check scope "$(has 'clarified scope')" "(clarified scope recorded)"
    check out_of_scope "$(has 'out of scope')" "(out-of-scope recorded)"
    check depth "$(has 'depth')" "(depth recorded)"
    check source_preferences "$(has 'source preferences|source preference')" "(source preferences recorded)"
    check constraints "$(has 'constraints?')" "(constraints recorded)"
    ;;
  scope)
    Q=$(items_under 'question')
    check questions "$(capped "${Q}" 3)" "(${Q} research questions, 3 expected)"
    check boundary "$(has 'in scope|out of scope|scope boundar|boundar')" "(scope boundary stated)"
    check policy "$(has 'evidence policy|source (hierarchy|priority|reliab|order)|official.*>|academic.*>')" "(evidence policy stated)"
    if [[ $(has 'decision axes') == 1 ]] && grep -q 'CONFIRMED:' "${INPUT_FILE}" && ! grep -q 'CONFIRMED:.*<' "${INPUT_FILE}"; then
      check axes 1 "(Decision Axes with a filled CONFIRMED line)"
    else
      check axes 0 "(Decision Axes with a filled CONFIRMED line)"
    fi
    check vocabulary "$(family 'success criteria|acceptance' 'perspective' 'assumption' 'risk|constraint')" "(bounded word check)"
    ;;
  plan)
    KEYS=0
    for k in run_id intent brief agents subtopics budgets gates; do
      grep -qE "^${k}:" "${INPUT_FILE}" && KEYS=$((KEYS + 1))
    done
    check manifest_keys "$(capped "${KEYS}" 7)" "(${KEYS}/7 manifest keys present)"
    # The declaration is scored with the same rule the plan gate enforces: a
    # valid mode, the mode's cap, and a non-empty reason. A manifest without it
    # cannot reach 1.00.
    field() {
      awk -v key="$1" 'index($0, key ":") == 1 {
        sub(/^[^:]*:[[:space:]]*/, "")
        gsub(/["\r]/, "")
        sub(/[[:space:]]+$/, "")
        print
        exit
      }' "${INPUT_FILE}"
    }
    M=$(field execution_mode)
    X=$(field max_subagents)
    R=$(field execution_reason)
    MODE_OK=0
    case "$M" in delegate | inline) MODE_OK=1 ;; esac
    CAP_OK=0
    if [ "$M" = "delegate" ] && [[ "$X" =~ ^[1-5]$ ]]; then CAP_OK=1; fi
    if [ "$M" = "inline" ] && [ "$X" = "0" ]; then CAP_OK=1; fi
    REASON_OK=0
    if [ -n "$R" ]; then REASON_OK=1; fi
    check execution_mode "$MODE_OK" "(execution_mode delegate or inline)"
    check max_subagents "$CAP_OK" "(max_subagents matches the mode: 1..5 or 0)"
    check execution_reason "$REASON_OK" "(execution_reason one line)"
    block() { awk -v key="$1" '$0 ~ "^" key ":" { on = 1; next } /^[a-z_]+:/ { on = 0 } on && /^  (SCOPE|GATHER|VERIFY|FILTER|SYNTHESIZE|DECIDE|EVAL):/ { n++ } END { print n + 0 }' "${INPUT_FILE}"; }
    BUD=$(block budgets)
    check budgets "$(capped "${BUD}" 7)" "(${BUD}/7 phase budgets)"
    GAT=$(block gates)
    check gates "$(capped "${GAT}" 7)" "(${GAT}/7 phase gates)"
    ;;
  gather)
    SRC=$(count_rows 'sources')
    check sources "$(capped "${SRC}" 5)" "(${SRC} source rows, 5 expected)"
    check claims_sourced "$(claim_source_ratio)" "(${CLAIMS_SOURCED}/${CLAIMS_TOTAL} claim rows cite a source)"
    CONF=$(section_rows 'sources' | grep -ciE 'high|medium|low|verified|probable|official|academic' || true)
    check confidence "$(capped "${CONF}" "${SRC}")" "(${CONF}/${SRC} source rows carry a confidence or reliability label)"
    check preamble "$(has 'tooling preamble')" "(Tooling Preamble present)"
    if [[ ${URL_COUNT} -ge 2 ]]; then
      D=$(awk -v a="${DOMAIN_COUNT}" -v b="${URL_COUNT}" 'BEGIN { printf "%.2f", a / b }')
      check diversity "$(awk -v d="${D}" 'BEGIN { if (d >= 0.3) printf "1.00"; else printf "%.2f", d / 0.3 }')" "(${DOMAIN_COUNT} domains over ${URL_COUNT} URLs)"
    fi
    ;;
  verify)
    check audit "$(family 'citation' 'uncorroborated' 'conflict' 'fresh|stale' 'reachab|exist|accessible|404|broken')" "(bounded word check)"
    if [[ ${CLAIMS_TOTAL} -eq 0 ]]; then
      check uncorroborated_rate 0 "(no claims table to audit)"
    else
      R=$(awk -v a="${CLAIMS_UNCORROBORATED}" -v b="${CLAIMS_TOTAL}" 'BEGIN { printf "%.2f", a / b }')
      check uncorroborated_rate "$(awk -v r="${R}" 'BEGIN { if (r < 0.2) printf "1.00"; else if (r < 0.5) printf "0.50"; else print 0 }')" "(${CLAIMS_UNCORROBORATED}/${CLAIMS_TOTAL} claims uncorroborated, <0.2 expected)"
    fi
    check verdict "$(has 'verdict|PASS|WARN|FAIL')" "(audit verdict present)"
    check preamble "$(has 'tooling preamble')" "(Tooling Preamble present)"
    ;;
  filter)
    if [[ ${WORDS} -le 5000 ]]; then check budget 1 "(${WORDS} words, cap 5000)"; else check budget 0 "(${WORDS} words, cap 5000)"; fi
    check stats "$(has 'input claims|output claims|removed|dedup|merge|compression')" "(compression stats present)"
    SRC=$(count_rows 'sources')
    check sources "$(capped "${SRC}" 3)" "(${SRC} source rows kept)"
    check claims_sourced "$(claim_source_ratio)" "(${CLAIMS_SOURCED}/${CLAIMS_TOTAL} claim rows cite a source)"
    check conflicts "$(has 'conflict')" "(conflicts preserved or declared absent)"
    ;;
  synthesize)
    check citation_table "$(has 'citation table|## sources|references')" "(citation table present)"
    A=$(claim_source_ratio)
    check citation_accuracy "$(awk -v a="${A}" 'BEGIN { if (a >= 0.8) printf "1.00"; else printf "%.2f", a }')" "(${CLAIMS_SOURCED}/${CLAIMS_TOTAL} claim rows cite a source, 0.8 expected)"
    SRC=$(count_rows 'sources|citation')
    check sources "$(capped "${SRC}" 3)" "(${SRC} source rows, 3 expected)"
    check structure "$(family 'executive summary|summary' 'finding' 'gap' 'recommend')" "(bounded word check)"
    ;;
  decide)
    check state "$(has 'ADOPT|DEFER|REJECT')" "(decision state present)"
    check reasoning "$(has 'reasoning|rationale|because')" "(reasoning documented)"
    EV=$(count_rows 'evidence')
    check evidence "$(capped "${EV}" 3)" "(${EV} evidence rows, 3 expected)"
    check target "$(has 'milestone|target|task|ADR|queue')" "(target milestone, task or ADR named)"
    ;;
  eval)
    KEYS=0
    for k in sources_consulted claims_made claims_with_source uncorroborated_rate conflicts_found stale_sources decision tokens_used "wall_clock(_s)?"; do
      grep -qiE "^[-* |]*${k}[[:space:]]*[:=|]" "${INPUT_FILE}" && KEYS=$((KEYS + 1))
    done
    check metrics "$(capped "${KEYS}" 9)" "(${KEYS}/9 metric keys from research:tdd recorded)"
    check traced "$(has 'claims_with_source|claims traced|trace')" "(claim-to-evidence trace recorded)"
    check scores "$(has 'score|metric')" "(phase scores recorded)"
    ;;
  *)
    echo "ERROR: unknown phase '${PHASE}'" >&2
    exit 2
    ;;
esac

SUM=0
for c in "${CHECKS[@]}"; do SUM=$(awk -v s="${SUM}" -v v="${c#*=}" 'BEGIN { printf "%.4f", s + v }'); done
SCORE=$(awk -v s="${SUM}" -v n="${#CHECKS[@]}" 'BEGIN { printf "%.2f", s / n }')
case "${SCORE}" in .*) SCORE="0${SCORE}" ;; esac

echo "${SCORE}" > "${SCORE_FILE}"
echo "${SCORE}"
