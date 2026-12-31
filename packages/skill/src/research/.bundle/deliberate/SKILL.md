---
name: research:deliberate
description: Gated written deliberation (conditional, no external tooling required).
trigger: synthesize/decide when alternatives>=3 or confidence<0.9 or conflict>0.3
---

# research:deliberate -- Gate: SYNTHESIZE / DECIDE (conditional)

## Trigger (conditional -- skip = not deliberative)

Run ONLY when at least one holds:
- alternatives >= 3
- confidence < 0.9
- conflict > 0.3

Otherwise record `findings/<run-id>/seqthink-evidence.md` as `SKIPPED: <reason>` -- gate passes without deliberation.

## Invocation (when triggered)

No MCP is required. Write the deliberation directly as a structured decision record:
- list at least two hypotheses that could explain the evidence
- state the branch point or revision that changed your assessment
- run a reversal test per hypothesis: what evidence would overturn it, and does the evidence rule that out?

An optional external reasoning tool may assist, but the written artifact below is sufficient on its own.

## Artifact

`findings/<run-id>/seqthink-evidence.md` MUST contain (non-placeholder):
- Trigger values (alternatives/confidence/conflict)
- Hypothesis count >= 2
- At least one `Branch:` or `Revision:` marker
- Reversal test sentence per hypothesis

Failure to produce artifact -> `research-gate.sh` SYNTHESIZE/DECIDE exits 1.

## Budget

Carved from `synthesize` Phase: **2 min / 3K tokens** (see `phase-budgets.conf`). Not additive -- synthesize total stays 10 min / 15K; 8 min / 12K remains for synthesis prose.
