---
name: harness:deliberate
description: Gated written deliberation for report and merge decisions.
trigger: report/merge when alternatives>=3 or confidence<0.9 or conflict>0.3
aliases: ["research:deliberate"]
---

# harness:deliberate -- Gate: harness:report / harness:merge (conditional)

Run when the trigger holds during `harness:report` or `harness:merge`: at least 3 alternatives, confidence below 0.9, or conflict above 0.3.

**Budget:** 2 minutes / 3000 tokens (`deliberate=3000` in `stage-budgets.conf`, carved from the report budget, not additive).

**No MCP is required.** Write the deliberation as structured text; a sequential-thinking MCP tool is optional.

Write `<harness-evidence>/<run-id>/seqthink-evidence.md` containing:
- the trigger values that fired (alternatives, confidence, conflict)
- at least 2 hypotheses
- `Branch:` and `Revision:` lines
- a reversal test for each hypothesis: what evidence would change the decision

When the trigger does not hold, write `SKIPPED: <reason>` to the same file.

Gate: `harness-gate.sh <run-id> report` and `harness-gate.sh <run-id> merge` check this artifact conditionally when the run evidence contains the trigger markers.
