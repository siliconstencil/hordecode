---
name: research
description: "Use to run the research pipeline end-to-end: ask -> scope -> plan -> gather -> verify -> filter -> synthesize -> decide -> eval"
trigger: "Use to run the research pipeline end-to-end: ask -> scope -> plan -> gather -> verify -> filter -> synthesize -> decide -> eval"
---

# Research Pipeline -- Root Orchestrator

Orchestrate a complete research pipeline run. Mirrors `harness` root skill.

## Pipeline Phases

```
ASK -> SCOPE -> PLAN -> GATHER -> VERIFY -> FILTER -> SYNTHESIZE -> DECIDE -> EVAL
```

## When to Use

- User asks a research question that needs multiple sources
- Complex analysis requiring evidence, citation audit, and a decision
- Any task that needs a structured research document

## Triage

- Simple factual question with one verifiable answer: answer directly or use the `deep-research` skill; do not start the nine-phase pipeline.
- Narrow single-source lookup: answer directly and cite the source.
- Multi-source analysis, evidence audit, or decision record: run the nine-phase pipeline below.

## Workflow

1. **ASK**: Clarify user intent via `research:ask`. Never assume. Record verbatim intent.
2. **SCOPE**: Decompose via `research:scope`. Produce `brief.md` in `findings/<run-id>/`. Get user approval on brief before proceeding.
3. **PLAN**: Create run manifest via `research:plan`. Declare `execution_mode`, `execution_reason` and `max_subagents`, then assign agents, budgets, gates.
4. **GATHER**: Execute parallel research via `research:execute` + `research:parallel`. Each sub-agent writes `evidence.md` with source + confidence.
5. **VERIFY**: Audit evidence via `research:review`. Check citations, flag UNCORROBORATED, surface conflicts.
6. **FILTER**: Compress via `research:verify`. Keep claim + source reference + confidence + flags, and enforce token budget.
7. **SYNTHESIZE**: Write ONE-SHOT report via `research:report`. Citation table required.
8. **DECIDE**: Produce decision record via `research:merge`. ADOPT/DEFER/REJECT + reason + milestone.
9. **EVAL**: Score the run via `research:tdd`. Record metrics. Then reconcile the declared
   mode with the session graph:
   `bash scripts/research-mode-check.sh <run-id> <root-session-id>`
   (cwd = the project root; `HORDECODE_DB` overrides the database path).

## Run ID

Format: `<YYYY-MM-DD>-<topic-kebab>-<seq>`. Example: `2026-07-31-db-metadata-taxonomy-01`.

## Findings Directory

Every run writes to `findings/<run-id>/`, relative to the project root where the research scripts run:
- `brief.md` (SCOPE output)
- `evidence.md` (GATHER output, per-phase)
- `gather.evidence` with Gate A evidence records (source URL, quote, support verdict, method)
- `report.md` (SYNTHESIZE output)
- `decision.md` (DECIDE output)
- `cite-audit.md` and `cite-gate-a.txt` / `cite-gate-b.txt` (live citation gate output)
- `<phase>.gate` (gate pass/fail record)

This is the single output root for research runs. Legacy outputs under `docs/<pipeline>/reports`
remain readable; new runs never write there.

## Methodology

A multi-report research series on one topic follows the six-phase standard in `METHODOLOGY.md`
(DETAILED-REPORT, INDUSTRY-EQUIVALENTS, DEEP-DIVE, CONCLUSION, VALIDATION, COMPARISON). Read it
before starting a series; FINAL promotion of a series is blocked until its mandatory phases exist.

## Evidence Policy (binding)

- Sources: academic/official > industry-primary > industry-secondary > blog
- UNCORROBORATED: any claim without verifiable source is flagged
- Freshness: web sources from the last 6 months (counted from today) preferred; older flagged stale

## Parallelism

- Delegation is the default: one subagent per independent research branch, 3-5 typical, at most
  `max_subagents` at once (cap 5). Each subagent gets an objective, output format, sources/tools
  and boundaries.
- Inline only for a narrow single-branch question; `execution_reason` says why.
- Max 5 gather sub-agents (isolated context per sub-agent). The cap and the inline zero count
  gather children only; verification and audit children are exempt and reported separately.
  The exempt agent set is `conf/mode-exempt-agents.conf` (currently `explore` and
  `research-auditor`); the check script and its tests both read that file.
- Sub-agent failure isolated (does not abort siblings)
- Synthesis is ONE-SHOT, never multi-agent
- The plan gate validates the declaration; `scripts/research-mode-check.sh <run-id>
  <root-session-id>` reconciles it with the session graph after the run, counting gather
  children, reporting verify/audit children separately, and excluding `checkpoint-writer`
  children.

## Gate Ordering

Sequential: evidence -> citation -> token. Each gate must pass before next phase.

## Integration

- Decision log: add a decision row per finding when the project keeps one
- Project memory: every run records a timestamped decision entry with the `memory_add` tool

## Scripts

- `scripts/research-gate.sh` -- evidence check, DRAFT/FINAL
- `scripts/research-mode-check.sh` -- declared execution mode vs the session graph (gather
  children counted; verify/audit exempt; checkpoint-writer excluded)
- `scripts/research-score.sh` -- per-phase keyword scoring
- `scripts/research-aggregate.sh` -- run-level aggregation
- `scripts/research-cite.sh` -- live citation gate: Gate A (URL status for every URL, quote/support/numeric checks on evidence records) and Gate B (report marker resolution, sentence support, unverified labels, ALCE-style citation recall/precision)
