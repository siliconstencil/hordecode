# Research Brief

> Run ID: `<run-id>`
> Date: `<YYYY-MM-DD>`
> User intent: `<verbatim user question>`

---

## Research Questions

<!-- List of specific questions to answer. Perspective-guided (STORM): discover N perspectives, one question per perspective. -->

1. `<question 1>`
2. `<question 2>`

## Scope Boundaries

- **In scope**: `<what this run covers>`
- **Out of scope**: `<what this run does NOT cover>`

## Evidence Policy

- Sources: academic/official > industry-primary > industry-secondary > blog
- UNCORROBORATED: any claim without verifiable source is flagged
- Freshness: web sources from the last 6 months (counted from today); older flagged as stale

## Decision Axes (scope gate)

<!-- Decision axes output: facts vs decisions split. Required for scope gate. -->
- **Requirements**: `<what must hold>`
- **Scope**: `<boundaries>`
- **Architecture**: `<constraints/interfaces>`
- **Testing**: `<verification>`
- **Constraints**: `<time/tokens/deps>`
- **CONFIRMED**: `<explicit user confirmation marker -- gate requires this line non-empty, e.g. CONFIRMED: 2026-08-09>`

## Success Criteria

- Every question has at least 1 verifiable source
- UNCORROBORATED rate < 20%
- Decision state (ADOPT/DEFER/REJECT) for each finding
