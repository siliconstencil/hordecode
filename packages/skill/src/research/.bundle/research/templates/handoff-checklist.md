# Handoff Redaction Checklist (reference)

> Apply before checkpoint writer / MEMORY.md append. Redaction rules as checklist, not a new phase.

- [ ] No secrets in handoff (tokens, service suffixes, personal names beyond role)
- [ ] No system prompt leakage
- [ ] No raw tool output with credentials
- [ ] Decision vs fact separated (facts remain, tentative decisions marked)
- [ ] Source lines kept or explicitly marked UNCORROBORATED
- [ ] Token budget noted (handoff <= 3K)

Reference only. Gate: manual review, not mechanical exit-code.
