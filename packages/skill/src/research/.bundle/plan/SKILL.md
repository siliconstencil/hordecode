---
name: research:plan
description: "Use after scope to create the run manifest: phases, agents, budgets, gates"
trigger: "Use after scope to create the run manifest: phases, agents, budgets, gates"
---

# Research:Plan -- Run Manifest

Create the run manifest: which agents, which phases, what budgets, what gates. Mirrors `harness:plan`.

## When to Use

- After `research:scope` produces the brief
- Before `research:execute` dispatches gather agents

## Run Manifest

Write `findings/<run-id>/manifest.yaml`:

```yaml
run_id: <YYYY-MM-DD>-<topic>-<seq>
intent: <verbatim user question>
brief: findings/<run-id>/brief.md
status: DRAFT
execution_mode: <delegate|inline>
execution_reason: <one line: why this mode fits the brief>
max_subagents: <delegate 1..5; inline 0>
model_roles:
  research: <default or specific model>
  compression: <default>
  synthesis: <default>
  decision: <default>
agents:
  gather: <N sub-agents, one per subtopic from brief>
  verify: evidence-auditor
  filter: general
  synthesize: Architect role
  decide: Architect role
subtopics:
  - "<subtopic 1>"
  - "<subtopic 2>"
budgets:
  SCOPE: 5min / 10K tokens
  GATHER: 15min / 40K tokens
  VERIFY: 5min / 5K tokens
  FILTER: 3min / 5K tokens
  SYNTHESIZE: 10min / 15K tokens
  DECIDE: 5min / 5K tokens
  EVAL: 3min / 3K tokens
gates:
  SCOPE: brief.md exists + user approval
  GATHER: evidence.md exists, N >= coverage threshold
  VERIFY: research-cite.sh exit 0
  FILTER: token budget under cap
  SYNTHESIZE: report.md citation table complete
  DECIDE: decision.md + project decision log row (optional)
  EVAL: research-score.sh scores recorded
```

## Delegation

Delegation is the default: split the brief into independent research branches and run one
subagent per branch, 3-5 typical, at most `max_subagents` gather subagents at once. Give each
subagent the objective, output format, sources/tools and boundaries (see `research:subagent`).
Use inline only for a narrow single-branch question; the reason line must say why. The cap and
the inline zero count gather children only; verify/audit children (`conf/mode-exempt-agents.conf`:
`explore`, `research-auditor`) are exempt and reported separately.

The plan gate validates the declaration (`delegate`: 1..5, `inline`: 0, non-empty reason).
After the run, `scripts/research-mode-check.sh <run-id> <root-session-id>` reconciles the
declaration with the session graph; it counts gather children, reports verify/audit children
separately, and excludes `checkpoint-writer` children.

## Budget Defaults

Per `../research/conf/phase-budgets.conf` (when available). Override in manifest if needed.

## Gate

Manifest must exist before GATHER starts. `research-gate.sh` checks manifest existence and the
execution declaration as part of the PLAN gate. After the run, `research-mode-check.sh` checks
the declaration against the actual child graph.
