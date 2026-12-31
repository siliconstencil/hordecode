#!/usr/bin/env bash
# research-cite.sh -- live citation gate for research runs
# Usage: ./research-cite.sh <run-id> [--evidence-only]
# Gate A (intake): every evidence record needs source URL, verbatim quote, PASS support verdict,
#   method, numerals in the claim occurring in the quote; all URLs are fetched and classified
#   resolved / unreachable / broken. Broken or unsupported records fail; unreachable sources are
#   flagged as unverified for Gate B.
# Gate B (report assembly): every [n] marker must resolve through the Sources list to a Gate A
#   record whose quote supports the final sentence (numerals in quote, token coverage >= 50%);
#   unconfirmed references must be visibly labeled [UNVERIFIED]; recall and precision are reported.
# Output: cite-audit.md plus cite-gate-a.txt / cite-gate-b.txt in findings/<run-id>/.
# Exit 0 pass, 1 fail.

set -euo pipefail

SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

valid_url() {
  local u="$1"
  [[ "$u" =~ ^https?://([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}(:[0-9]+)?(/[^[:space:]]*)?$ ]] && return 0
  [[ "$u" =~ ^https?://localhost(:[0-9]+)?(/[^[:space:]]*)?$ ]] && return 0
  [[ "$u" =~ ^https?://127\.0\.0\.1(:[0-9]+)?(/[^[:space:]]*)?$ ]] && return 0
  return 1
}

check_url_emit() {
  local url="$1" status http rc
  if ! valid_url "$url"; then
    printf '%s\tbroken\t000\t0\n' "$url"
    return 0
  fi
  http="000"
  rc=0
  http=$(curl -s -L -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 20 "$url" 2>/dev/null) || rc=$?
  http=${http:-000}
  if [[ "$rc" -eq 6 || "$rc" -eq 3 || "$rc" -eq 1 || "$rc" -eq 2 ]]; then
    status=broken
  elif [[ "$http" =~ ^2[0-9][0-9]$ ]]; then
    # Headers arrived (even if a slow body hit the transfer cap): the URL resolves.
    status=resolved
  elif [[ "$http" =~ ^(400|404|410)$ ]]; then
    status=broken
  else
    status=unreachable
  fi
  printf '%s\t%s\t%s\t%s\n' "$url" "$status" "$http" "$rc"
}

if [[ "${1:-}" == "--check-url" ]]; then
  check_url_emit "${2:-}"
  exit 0
fi

RUN_ID="${1:?Usage: research-cite.sh <run-id> [--evidence-only]}"
shift || true
EVIDENCE_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --evidence-only) EVIDENCE_ONLY=1 ;;
    *) echo "ERROR: unknown argument: $arg" >&2; exit 2 ;;
  esac
done

FINDINGS_DIR="findings/${RUN_ID}"
AUDIT_MD="${FINDINGS_DIR}/cite-audit.md"
STATUS_TSV="${FINDINGS_DIR}/cite-audit.status.tsv"
GATE_A_OUT="${FINDINGS_DIR}/cite-gate-a.txt"
GATE_B_OUT="${FINDINGS_DIR}/cite-gate-b.txt"

if [[ ! -d "${FINDINGS_DIR}" ]]; then
  echo "ERROR: findings directory not found: ${FINDINGS_DIR}" >&2
  exit 1
fi
if [[ ! -f "${FINDINGS_DIR}/gather.evidence" ]]; then
  echo "ERROR: gather evidence not found: ${FINDINGS_DIR}/gather.evidence" >&2
  exit 1
fi

EVIDENCE_FILES=("${FINDINGS_DIR}/gather.evidence")
shopt -s nullglob
for f in "${FINDINGS_DIR}"/evidence-*.md; do
  [[ "$f" == "${FINDINGS_DIR}/gather.evidence" ]] && continue
  EVIDENCE_FILES+=("$f")
done
shopt -u nullglob

# --- URL existence half (live for missing/expired entries, every URL) ---
URL_LIST="${FINDINGS_DIR}/.cite-urls.tmp"
grep -hoE 'https?://[^[:space:]]+' "${EVIDENCE_FILES[@]}" 2>/dev/null | sed -E 's/[][<>"`|),.;:]+$//' | sed '/^$/d' | sort -u > "$URL_LIST" || true
USE_CACHE=0
if [[ -z "${RESEARCH_CITE_REFRESH:-}" && -s "$STATUS_TSV" ]]; then
  CACHE_MTIME=$(stat -c %Y "$STATUS_TSV" 2>/dev/null || stat -f %m "$STATUS_TSV" 2>/dev/null || echo 0)
  NOW=$(date +%s)
  if [[ $((NOW - CACHE_MTIME)) -lt 86400 ]]; then USE_CACHE=1; fi
fi
if [[ ${USE_CACHE} -eq 1 ]]; then
  cut -f1 "$STATUS_TSV" | sort -u > "${STATUS_TSV}.urls"
  LC_ALL=C comm -23 "$URL_LIST" "${STATUS_TSV}.urls" > "${STATUS_TSV}.missing" || true
  if [[ -s "${STATUS_TSV}.missing" ]]; then
    xargs -0 -P 4 -n 1 bash "$SELF" --check-url < <(tr '\n' '\0' < "${STATUS_TSV}.missing") >> "$STATUS_TSV"
    sort -o "$STATUS_TSV" "$STATUS_TSV"
  fi
  rm -f "${STATUS_TSV}.urls" "${STATUS_TSV}.missing"
else
  : > "$STATUS_TSV"
  if [[ -s "$URL_LIST" ]]; then
    xargs -0 -P 4 -n 1 bash "$SELF" --check-url < <(tr '\n' '\0' < "$URL_LIST") >> "$STATUS_TSV"
    sort -o "$STATUS_TSV" "$STATUS_TSV"
  fi
fi
rm -f "$URL_LIST"

# --- Gate A: evidence record validation ---
A_RC=0
if ! awk -v statusfile="$STATUS_TSV" -v finddir="$FINDINGS_DIR" '
function trim(s){ sub(/^[[:space:]]+/,"",s); sub(/[[:space:]]+$/,"",s); return s }
function stripq(s){ s=trim(s); if (substr(s,1,1)=="\"" && substr(s,length(s),1)=="\"") s=substr(s,2,length(s)-2); return trim(s) }
function normws(s){ gsub(/[[:space:]]+/," ",s); return tolower(trim(s)) }
function nums(s, out,   n, t, seen) {
  delete seen; n=0
  while (match(s,/[0-9]+([.,][0-9]+)*/)) {
    t=substr(s,RSTART,RLENGTH); sub(/[.,]+$/,"",t)
    if (!(t in seen)) { seen[t]=1; out[++n]=t }
    s=substr(s,RSTART+RLENGTH)
  }
  return n
}
function addprob(m){ prob = (prob=="" ? m : prob "; " m) }
function flush(   st, i, na, arr, path, snap, l, lowerq, un) {
  if (!had) return
  had=0; prob=""; un=0
  if (id=="") addprob("record has no id")
  if (claim=="") addprob("record has no claim text")
  if (source=="") addprob("missing source URL")
  else if (!(source in status)) addprob("source URL not audited: " source)
  else {
    st=status[source]
    if (st=="broken") addprob("source URL broken/non-existent (" code[source] "): " source)
    else if (st=="unreachable") un=1
  }
  if (support!="PASS") addprob("support verdict is " (support=="" ? "missing" : support) " (FAIL/UNSURE never verifies)")
  if (quote=="" || quote ~ /^<.*>$/) addprob("missing verbatim quote")
  if (method=="") addprob("missing method (exact|nli|llm)")
  if (snapshot!="" && snapshot!="na" && snapshot!="-" && quote!="") {
    path=snapshot; if (path !~ /^\//) path=finddir "/" path
    snap=""
    while ((getline l < path) > 0) snap = snap " " l
    close(path)
    if (snap=="") addprob("snapshot not found: " path)
    else if (index(normws(snap), normws(quote))==0) addprob("quote does not occur verbatim in snapshot")
  }
  na=nums(claim, arr); lowerq=tolower(quote)
  for (i=1;i<=na;i++) if (index(lowerq, arr[i])==0) addprob("number " arr[i] " not in supporting quote")
  nrec++
  if (prob!="") { nbad++; print "FAIL [" id "]: " prob }
  else if (un) { nunv++; print "WARN [" id "]: source unreachable (" code[source] ") -> must be labeled [UNVERIFIED] in report: " source }
  else { nok++; print "OK [" id "]: source=" source }
}
BEGIN { nrec=0; nok=0; nunv=0; nbad=0; had=0 }
FILENAME == statusfile { status[$1]=$2; code[$1]=$3; next }
{
  line=$0
  if (line ~ /^###[[:space:]]+\[[^]]+\]/) {
    flush()
    had=1
    id=line; sub(/^###[[:space:]]+\[/,"",id); sub(/\].*/,"",id)
    claim=line; sub(/^###[[:space:]]+\[[^]]+\][[:space:]]*/,"",claim); claim=trim(claim)
    source=""; quote=""; support=""; method=""; snapshot=""
    next
  }
  if (!had) next
  if (line ~ /^[-*][[:space:]]*[A-Za-z_]+:/) {
    tmp=line; sub(/^[-*][[:space:]]*/,"",tmp)
    key=tmp; sub(/:.*/,"",key); key=tolower(key)
    val=tmp; sub(/^[^:]*:[[:space:]]*/,"",val); val=trim(val)
    if (key=="source") source=val
    else if (key=="quote") quote=stripq(val)
    else if (key=="support") support=toupper(val)
    else if (key=="method") method=tolower(val)
    else if (key=="snapshot") snapshot=val
    next
  }
}
END {
  flush()
  print "SUMMARY records=" nrec " ok=" nok " unreachable=" nunv " failed=" nbad
  if (nrec==0) { print "FAIL: no evidence records found (Gate A requires ### [F*] records)"; exit 1 }
  if (nbad>0) exit 1
  exit 0
}
' "$STATUS_TSV" "${EVIDENCE_FILES[@]}" > "$GATE_A_OUT"; then
  A_RC=1
fi

# --- Gate B: report assembly ---
B_RC=0
: > "$GATE_B_OUT"
if [[ ${EVIDENCE_ONLY} -eq 0 ]]; then
  REPORT="${FINDINGS_DIR}/report.md"
  if [[ ! -f "$REPORT" ]]; then
    echo "FAIL: report not found: $REPORT" > "$GATE_B_OUT"
    B_RC=1
  elif ! awk -v statusfile="$STATUS_TSV" -v reportfile="$REPORT" '
function trim(s){ sub(/^[[:space:]]+/,"",s); sub(/[[:space:]]+$/,"",s); return s }
function stripq(s){ s=trim(s); if (substr(s,1,1)=="\"" && substr(s,length(s),1)=="\"") s=substr(s,2,length(s)-2); return trim(s) }
function addprob(m){ nprob++; problems[nprob]=m }
function nums_in(s, out,   n, t, seen) {
  delete seen; n=0
  while (match(s,/[0-9]+([.,][0-9]+)*/)) {
    t=substr(s,RSTART,RLENGTH); sub(/[.,]+$/,"",t)
    if (!(t in seen)) { seen[t]=1; out[++n]=t }
    s=substr(s,RSTART+RLENGTH)
  }
  return n
}
function content_tokens(text, out,   n, raw, i, t, seenT, m) {
  delete seenT; delete raw
  gsub(/https?:\/\/[^[:space:]]+/," ",text)
  gsub(/[^A-Za-z0-9]+/," ",text)
  n=split(tolower(text), raw, " ")
  m=0
  for (i=1;i<=n;i++) {
    t=raw[i]
    if (t=="") continue
    if (t ~ /^[0-9]+$/) continue
    if (length(t)<4) continue
    if (t in stop) continue
    if (!(t in seenT)) { seenT[t]=1; out[++m]=t }
  }
  return m
}
function supports(sentence, q, claim,   lowerq, arr, na, i, toks, nt, j, hit, cov, look) {
  why=""
  lowerq=tolower(q)
  na=nums_in(sentence, arr)
  for (i=1;i<=na;i++) if (index(lowerq, arr[i])==0) { why="number " arr[i] " not in quote"; return 0 }
  nt=content_tokens(sentence, toks)
  if (nt==0) return 1
  look=tolower(q " " claim)
  hit=0
  for (j=1;j<=nt;j++) if (index(look, toks[j])>0) hit++
  cov=hit/nt
  if (cov < 0.5) { why="token coverage " sprintf("%.2f",cov) " < 0.50"; return 0 }
  return 1
}
function flush(   st, ok, na, arr, i, u) {
  if (!had) return
  had=0
  st = (source in status) ? status[source] : "missing"
  ok = (support=="PASS" && st=="resolved" && quote!="" && quote !~ /^<.*>$/) ? 1 : 0
  na=nums_in(claim, arr)
  for (i=1;i<=na;i++) if (index(tolower(quote), arr[i])==0) ok=0
  r++
  rec_claim[r]=claim; rec_quote[r]=quote; rec_url[r]=source; rec_verified[r]=ok
  if (source!="") url_recs[source] = (url_recs[source]=="" ? r : url_recs[source] "," r)
}
BEGIN {
  split("the and for that with this from are was were has have not but its their than then into over also more most such which when where while will can could would should about between after before under they them these those been being each other some only very just does did per via using used use how why what who whom whose all any both may might must own same too out off up down new one two three four five six seven eight nine ten", stoplist, " ")
  for (i in stoplist) stop[stoplist[i]]=1
}
FILENAME == statusfile { status[$1]=$2; code[$1]=$3; next }
FILENAME == reportfile { nr++; rl[nr]=$0; next }
{
  line=$0
  if (line ~ /^###[[:space:]]+\[[^]]+\]/) {
    flush()
    had=1
    claim=line; sub(/^###[[:space:]]+\[[^]]+\][[:space:]]*/,"",claim); claim=trim(claim)
    source=""; quote=""; support=""
    next
  }
  if (!had) next
  if (line ~ /^[-*][[:space:]]*[A-Za-z_]+:/) {
    tmp=line; sub(/^[-*][[:space:]]*/,"",tmp)
    key=tmp; sub(/:.*/,"",key); key=tolower(key)
    val=tmp; sub(/^[^:]*:[[:space:]]*/,"",val); val=trim(val)
    if (key=="source") source=val
    else if (key=="quote") quote=stripq(val)
    else if (key=="support") support=toupper(val)
    next
  }
}
END {
  flush()
  # Parse Sources section: N -> URL
  in_src=0
  for (i=1;i<=nr;i++) {
    line=rl[i]
    if (line ~ /^#+[[:space:]]+/) {
      if (tolower(line) ~ /sources|references/) in_src=1
      else in_src=0
    }
    if (in_src) {
      src_flag[i]=1
      if (match(line,/https?:\/\/[^[:space:]]+/)) {
        url=substr(line,RSTART,RLENGTH); gsub(/[][<>"`|),.;:]+$/,"",url)
        num=""
        if (match(line,/^[[:space:]]*[-*]?[[:space:]]*\|?[[:space:]]*\[?[0-9]+\]?[[:space:]]*(\||\.|\))/)) {
          num=substr(line,RSTART,RLENGTH); gsub(/[^0-9]/,"",num); sub(/^0+/,"",num)
        }
        if (num!="") src_url[num]=url
      }
    }
  }
  in_code=0
  recall_den=0; recall_num=0; prec_den=0; prec_num=0; unverified_labeled=0
  for (i=1;i<=nr;i++) {
    if (src_flag[i]) continue
    line=rl[i]
    if (line ~ /^[[:space:]]*```/) { in_code=!in_code; continue }
    if (in_code) continue
    if (line ~ /^#/) continue
    nm=0; delete mid; delete mlab
    s=line
    while (match(s,/\[[0-9]+([[:space:]]*,[[:space:]]*[0-9]+)*\]/)) {
      before=substr(s,1,RSTART-1); tok=substr(s,RSTART,RLENGTH); rest=substr(s,RSTART+RLENGTH)
      lab=0
      if (rest ~ /^[[:space:]]*\[UNVERIFIED\]/ || rest ~ /^[[:space:]]*\(UNVERIFIED\)/) lab=1
      if (!lab && before ~ /\[UNVERIFIED\][[:space:]]*$/) lab=1
      ids=tok; gsub(/[\[\]]/,"",ids)
      ni=split(ids,idparts,/[[:space:]]*,[[:space:]]*/)
      for (k=1;k<=ni;k++) { mid[++nm]=idparts[k]; mlab[nm]=lab }
      s=rest
    }
    if (nm==0) continue
    recall_den++
    clean=line
    gsub(/\[[0-9]+([[:space:]]*,[[:space:]]*[0-9]+)*\]/," ",clean)
    gsub(/\[UNVERIFIED\]/," ",clean); gsub(/\(UNVERIFIED\)/," ",clean)
    line_ok=1; verified_in_line=0
    for (k=1;k<=nm;k++) {
      n=mid[k]; lab=mlab[k]
      if (lab) { unverified_labeled++; line_ok=0; continue }
      prec_den++
      if (!(n in src_url) || src_url[n]=="") {
        addprob("citation [" n "] has no Sources entry (missing)")
        line_ok=0; continue
      }
      url=src_url[n]
      if (url_recs[url]=="") {
        addprob("citation [" n "] unresolved: no Gate A evidence record for " url)
        line_ok=0; continue
      }
      nr2=split(url_recs[url], rl2, ",")
      pick=0
      for (j=1;j<=nr2;j++) { idx=rl2[j]+0; if (rec_verified[idx]) { pick=idx; break } }
      if (pick==0) pick=rl2[1]+0
      if (!rec_verified[pick]) {
        addprob("citation [" n "] is not a verified record (support/status): " url)
        line_ok=0; continue
      }
      verified_in_line++
      if (supports(clean, rec_quote[pick], rec_claim[pick])) {
        prec_num++
      } else {
        addprob("citation [" n "] does not support sentence (" why "): " url)
        line_ok=0
      }
    }
    if (line_ok && verified_in_line>0) recall_num++
  }
  if (recall_den==0) addprob("report contains no [n] citations (Gate B requires resolvable markers)")
  for (i=1;i<=nprob;i++) print "FAIL: " problems[i]
  printf "SENTENCES_CITED=%d\nSENTENCES_SUPPORTED=%d\nCITATION_RECALL=%.3f\nCITATIONS_VERIFIED_CLAIMED=%d\nCITATIONS_SUPPORTED=%d\nCITATION_PRECISION=%.3f\nCITATIONS_LABELED_UNVERIFIED=%d\n", recall_den, recall_num, (recall_den>0 ? recall_num/recall_den : 0), prec_den, prec_num, (prec_den>0 ? prec_num/prec_den : 0), unverified_labeled
  if (nprob>0) exit 1
  exit 0
}
' "$STATUS_TSV" "${EVIDENCE_FILES[@]}" "$REPORT" > "$GATE_B_OUT"; then
    B_RC=1
  fi
fi

A_SUMMARY=$(grep '^SUMMARY' "$GATE_A_OUT" || true)
B_RECALL=$(grep '^CITATION_RECALL=' "$GATE_B_OUT" | cut -d= -f2 || true)
B_PRECISION=$(grep '^CITATION_PRECISION=' "$GATE_B_OUT" | cut -d= -f2 || true)

{
  echo "# Citation Audit -- Run ${RUN_ID}"
  echo ""
  echo "> Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo ""
  echo "## Summary"
  echo "- ${A_SUMMARY}"
  if [[ ${EVIDENCE_ONLY} -eq 0 ]]; then
    echo "- CITATION_RECALL=${B_RECALL:-n/a} CITATION_PRECISION=${B_PRECISION:-n/a}"
  fi
  echo ""
  echo "## Gate A (evidence records)"
  echo '```'
  cat "$GATE_A_OUT"
  echo '```'
  if [[ ${EVIDENCE_ONLY} -eq 0 ]]; then
    echo ""
    echo "## Gate B (report citations)"
    echo '```'
    cat "$GATE_B_OUT"
    echo '```'
  fi
  echo ""
  if [[ ${A_RC} -eq 0 && ${B_RC} -eq 0 ]]; then
    echo "**GATE: PASS**"
  else
    echo "**GATE: FAIL**"
  fi
} > "$AUDIT_MD"

grep -E '^(FAIL|WARN)' "$GATE_A_OUT" >&2 || true
if [[ ${B_RC} -ne 0 ]]; then
  grep -E '^FAIL' "$GATE_B_OUT" >&2 || true
fi

if [[ ${A_RC} -ne 0 || ${B_RC} -ne 0 ]]; then
  echo "Citation gate: FAIL (${A_SUMMARY}; recall=${B_RECALL:-n/a} precision=${B_PRECISION:-n/a})"
  exit 1
fi
echo "Citation gate: PASS (${A_SUMMARY}; recall=${B_RECALL:-n/a} precision=${B_PRECISION:-n/a})"
exit 0
