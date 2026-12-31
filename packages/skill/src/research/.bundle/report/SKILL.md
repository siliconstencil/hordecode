---
name: research:report
description: "Use during SYNTHESIZE phase to write the ONE-SHOT research report"
trigger: "Use during SYNTHESIZE phase to write the ONE-SHOT research report"
---

# Research:Report -- ONE-SHOT Synthesis

Write the research report in ONE-SHOT. No parallel section-writing (Cognition warning: parallel sections produce disjoint reports). Mirrors `harness:report`.

## When to Use

- After FILTER phase compresses evidence
- Before DECIDE produces the decision record
- This is the synthesis step: all evidence -> one coherent report

## Report Structure

Use template at `../research/templates/report.md`:

1. **Executive Summary** (1-3 paragraphs, answers the user's original question)
2. **Method** (how research was conducted, phases, tools)
3. **Findings** (evidence-based, each with source reference)
4. **Gap Analysis** (what exists vs what's planned)
5. **Recommendation** (concrete, actionable, evidence-backed)
6. **Risks & Open Items**
7. **Sources** (citation table: every claim traces to a source row)

## Citation Table

Required. Every finding must reference a source row. `research:tdd` checks this.

| # | Source | Type | Date | Verified |
|---|--------|------|------|----------|
| 1 | <source> | <academic|official|industry|blog> | <date> | [x] or [ ] |

## Rules

1. **ONE-SHOT**: write the full report in a single pass. No section-by-section parallel writing.
2. **Citation required**: no claim without a source reference. Every `[n]` marker must resolve through the Sources list to a Gate A evidence record whose quote supports the final sentence; numerals in the sentence must occur in that quote.
3. **Unverified references**: a source whose URL was unreachable at Gate A, or any claim without PASS support, must be rendered with `[UNVERIFIED]` next to its marker (`[n] [UNVERIFIED]`) and listed as unverified in the citation table. Never present it as verified.
4. **UNCORROBORATED preserved**: flagged claims from VERIFY phase carry through.
5. **Evidence policy**: legacy databank not citable; academic/official preferred.
6. **ASCII-only**: no emoji, no non-Latin characters in system artifacts.

## Output

Write `findings/<run-id>/report.md`; that file is the final report and the only copy. Do not write it anywhere else (no `docs/`, no path outside the project). Promote it to a `research/<topic>/` directory (METHODOLOGY.md) only when the user asks for it.

## Gate

- Citation table present: PASS
- Every finding has at least 1 source: PASS
- Live Gate B (`research-cite.sh`): every `[n]` resolves to a verified evidence record, every final sentence is supported by the cited quote, unverified references are labeled `[UNVERIFIED]`; recall and precision are recorded in `cite-audit.md`
- Exit code: 0 (pass) or 1 (fail)

Mechanical gate (run it; the checks above are not self-enforcing): write
`findings/<run-id>/synthesize.evidence` from `../research/templates/evidence.md` and carry the report's Citation Table and the sources behind it.
Delete or mark `na` the conditional slots you do not use. Then, from the project root (the gate
reads `findings/` relative to the working directory), run the gate script, resolving its path
against this skill's base directory:

```bash
bash ../research/scripts/research-gate.sh <run-id> synthesize
```

Non-zero exit means this phase did not earn its evidence: STOP, fix the evidence file and re-run
the gate. Do not start the next phase until it exits 0.
