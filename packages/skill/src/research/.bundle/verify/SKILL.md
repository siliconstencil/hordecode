---
name: research:verify
description: "Use during FILTER phase to compress and deduplicate verified evidence"
trigger: "Use during FILTER phase to compress and deduplicate verified evidence"
---

# Research:Verify -- Compression & Dedup

Compress verified evidence: keep claim, source reference, confidence, and flags. Deduplicate overlapping claims and sources. Enforce token budget. Mirrors `harness:verify`.

## When to Use

- After VERIFY phase audits evidence
- Before SYNTHESIZE writes the report
- Goal: reduce token cost for the synthesizer while preserving signal

## Dispatch

Run the compression in a `general` subagent via the `supervisor` tool with the
`../subagent/research-revise-prompt.md` template; it writes `findings/<run-id>/filtered-evidence.md`.

## Compression Rules

1. **Keep**: claim text (one sentence), source reference, confidence level, UNCORROBORATED flag, conflict flag, and the Gate A record or quote anchor that supports the claim
2. **Drop**: long raw evidence text, verbatim quote bodies, tool output details
3. **Deduplicate**: two sources about the same source -> merge into one source row; two rows about the same claim -> one claim row keeping all source references
4. **Merge**: overlapping claims about the same fact -> one claim line keeping the highest-confidence source and every source reference

## Token Budget

Per manifest (default 5K tokens for FILTER output). If over budget:
- Drop lowest-confidence sources first
- Drop stale-flagged sources next
- Never drop all sources for a subtopic (minimum 1 per subtopic)

## Output

Write `findings/<run-id>/filtered-evidence.md`:
```markdown
# Filtered Evidence -- Run <run-id>
## Sources (deduplicated): N
| # | Source | Type | Title | Confidence |
|---|--------|------|-------|------------|
| 1 | <source> | <academic|official|industry|blog> | <title> | <high|medium|low> |

## Claims
| # | Claim | Sources | Confidence | Flags | Subtopic |
|---|-------|---------|------------|-------|----------|
| 1 | <claim text> | <source #, with Gate A record or quote anchor> | <high|medium|low> | <UNCORROBORATED|CONFLICT|STALE|--> | <subtopic> |
```

The Claims table is required: filtering must not delete claims or their link to sources. The synthesizer traces every claim to its source through this table.

## Gate

- At least 1 source per subtopic: PASS
- Token budget under cap: PASS
- Exit code: 0 (pass) or 1 (fail)

Mechanical gate (run it; the checks above are not self-enforcing): write
`findings/<run-id>/filter.evidence` from `../research/templates/evidence.md` and carry the filtered evidence (sources and claims with confidence); the gate fails it above 5,000 words. This skill is the pipeline's FILTER phase, so the gate phase is `filter`.
Delete or mark `na` the conditional slots you do not use. Then, from the project root (the gate
reads `findings/` relative to the working directory), run the gate script, resolving its path
against this skill's base directory:

```bash
bash ../research/scripts/research-gate.sh <run-id> filter
```

Non-zero exit means this phase did not earn its evidence: STOP, fix the evidence file and re-run
the gate. Do not start the next phase until it exits 0.
