# Upstream map

What in this tree belongs to upstream opencode, what Hordecode changed, and what only Hordecode has.
Regenerate with `bun run script/upstream-map.ts` (writes this file and `docs/upstream-map-files.tsv`).

Reference points:

- Git base: upstream tag `v1.17.18` (an ancestor of `main`).
- Parity reference: opencode 1.19.6 checkout at `../repos/opencode-1.19.6`.
- MiMo Code references: `../repos/mimocode-v0.1.5` (starting base) and `../repos/mimocode-v0.1.11` (parity), selective from 0.1.12.

## Classes

| class | meaning | rule for changes |
|---|---|---|
| PARITY | identical to opencode 1.19.6 | Base file, maintained by Hordecode. Change it when the change is needed and measured: reason, test, one provenance line. |
| LAGGING | identical to v1.17.18, upstream has moved on | Base file; take the upstream change when it helps, or replace it with a better one. |
| FORK_DELTA | upstream file that Hordecode modified | A changed base file. Each hunk carries one provenance line (upstream or MiMo file:line it departs from). |
| FORK_ONLY | exists only in Hordecode | Hordecode owns it. Custom features and the MiMo delta-port live here. |
| kept (upstream removed) | Hordecode still carries a file upstream deleted | Decide per file at the next port. |
| UPSTREAM_ONLY | present in 1.19.6, absent here | Not yet ported (deliberately dropped: `packages/console`, `packages/stats`). |

Totals: PARITY 4855, LAGGING 17, FORK_DELTA 1005, FORK_ONLY 1624, FORK_KEPT_UPSTREAM_REMOVED 20, UPSTREAM_ONLY 72.

## Packages that are entirely Hordecode's

agent, bus, control-plane, cron, global, inbox, memory, project, shared, skill, supervisor, task, workflow.

`packages/skill` carries the harness skill bundle; `packages/supervisor` is the MiMo "actor" port; the harness pipeline is the MiMo "compose" port. Both are customized, neither is a verbatim copy.

## Shared packages (upstream-owned, with a Hordecode delta)

| path | parity | lagging | fork delta | fork only | kept (upstream removed) | upstream only |
|---|---|---|---|---|---|---|
| packages/opencode | 521 | 0 | 306 | 461 | 3 | 5 |
| packages/core | 357 | 0 | 131 | 408 | 0 | 5 |
| packages/tui | 120 | 1 | 118 | 171 | 0 | 5 |
| packages/desktop | 132 | 3 | 170 | 3 | 1 | 1 |
| packages/app | 552 | 4 | 88 | 0 | 4 | 4 |
| packages/web | 646 | 0 | 59 | 0 | 0 | 0 |
| packages/ui | 1651 | 0 | 45 | 0 | 0 | 1 |
| packages/server | 27 | 0 | 4 | 14 | 0 | 0 |
| packages/cli | 22 | 0 | 3 | 7 | 0 | 0 |
| packages/client | 11 | 0 | 10 | 0 | 0 | 0 |
| packages/plugin | 35 | 0 | 6 | 4 | 0 | 1 |
| packages/schema | 66 | 0 | 8 | 0 | 0 | 0 |
| packages/sdk | 42 | 0 | 6 | 0 | 0 | 0 |
| packages/enterprise | 32 | 0 | 4 | 0 | 0 | 0 |
| packages/protocol | 23 | 0 | 3 | 0 | 0 | 0 |
| packages/session-ui | 117 | 0 | 3 | 0 | 0 | 0 |
| packages/function | 2 | 0 | 2 | 0 | 0 | 2 |
| packages/sdk-next | 7 | 0 | 2 | 0 | 0 | 0 |
| packages/slack | 5 | 0 | 2 | 0 | 0 | 0 |
| packages/codemode | 39 | 0 | 1 | 0 | 0 | 1 |
| packages/effect-drizzle-sqlite | 25 | 0 | 1 | 0 | 0 | 0 |
| packages/http-recorder | 23 | 0 | 1 | 0 | 0 | 0 |
| packages/httpapi-codegen | 15 | 0 | 1 | 0 | 0 | 0 |
| packages/llm | 151 | 0 | 1 | 0 | 0 | 0 |
| packages/storybook | 17 | 8 | 1 | 0 | 0 | 2 |
| packages/containers | 8 | 0 | 0 | 0 | 0 | 0 |
| packages/docs | 24 | 0 | 0 | 0 | 0 | 0 |
| packages/effect-sqlite-node | 0 | 0 | 0 | 0 | 0 | 4 |
| packages/identity | 6 | 0 | 0 | 0 | 0 | 0 |
| packages/script | 4 | 0 | 0 | 0 | 0 | 0 |

A package with zero LAGGING and zero UPSTREAM_ONLY rows is at parity. LAGGING and UPSTREAM_ONLY rows show where upstream moved on; take those changes selectively when they help.

## Root and tooling

| path | parity | lagging | fork delta | fork only | kept (upstream removed) | upstream only |
|---|---|---|---|---|---|---|
| .github | 20 | 0 | 10 | 5 | 8 | 32 |
| script | 14 | 1 | 3 | 7 | 0 | 4 |
| docs | 0 | 0 | 0 | 7 | 0 | 0 |
| infra | 0 | 0 | 3 | 0 | 4 | 0 |
| patches | 19 | 0 | 1 | 1 | 0 | 0 |
| .gitignore | 0 | 0 | 1 | 0 | 0 | 0 |
| .husky | 0 | 0 | 1 | 0 | 0 | 0 |
| .oxlintrc.json | 0 | 0 | 1 | 0 | 0 | 0 |
| AGENTS.md | 0 | 0 | 1 | 0 | 0 | 0 |
| assets | 0 | 0 | 0 | 1 | 0 | 0 |
| CHANGELOG.md | 0 | 0 | 0 | 1 | 0 | 0 |
| CLAUDE.md | 0 | 0 | 0 | 1 | 0 | 0 |
| CODE_OF_CONDUCT.md | 0 | 0 | 0 | 1 | 0 | 0 |
| CONTRIBUTING.md | 0 | 0 | 1 | 0 | 0 | 0 |
| install | 0 | 0 | 1 | 0 | 0 | 0 |
| LICENSE | 0 | 0 | 1 | 0 | 0 | 0 |
| package.json | 0 | 0 | 1 | 0 | 0 | 0 |
| README.md | 0 | 0 | 1 | 0 | 0 | 0 |
| ROADMAP.md | 0 | 0 | 0 | 1 | 0 | 0 |
| sdks | 15 | 0 | 1 | 0 | 0 | 0 |
| SECURITY.md | 0 | 0 | 1 | 0 | 0 | 0 |
| sst.config.ts | 0 | 0 | 1 | 0 | 0 | 0 |
| TOOLBOX.md | 0 | 0 | 0 | 1 | 0 | 0 |
| USE_RESTRICTIONS.md | 0 | 0 | 0 | 1 | 0 | 0 |
| .dockerignore | 1 | 0 | 0 | 0 | 0 | 0 |
| .editorconfig | 1 | 0 | 0 | 0 | 0 | 0 |
| .gitattributes | 1 | 0 | 0 | 0 | 0 | 0 |
| .gitleaksignore | 1 | 0 | 0 | 0 | 0 | 0 |
| .opencode | 38 | 0 | 0 | 0 | 0 | 1 |
| .prettierignore | 1 | 0 | 0 | 0 | 0 | 0 |
| .vscode | 2 | 0 | 0 | 0 | 0 | 0 |
| .zed | 1 | 0 | 0 | 0 | 0 | 0 |
| bunfig.toml | 1 | 0 | 0 | 0 | 0 | 0 |
| CONTEXT.md | 1 | 0 | 0 | 0 | 0 | 0 |
| flake.lock | 1 | 0 | 0 | 0 | 0 | 0 |
| flake.nix | 1 | 0 | 0 | 0 | 0 | 0 |
| github | 10 | 0 | 0 | 0 | 0 | 0 |
| nix | 6 | 0 | 0 | 0 | 0 | 0 |
| perf | 1 | 0 | 0 | 0 | 0 | 0 |
| README.ar.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.bn.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.br.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.bs.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.da.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.de.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.es.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.fr.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.gr.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.it.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.ja.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.ko.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.no.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.pl.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.ru.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.th.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.tr.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.uk.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.vi.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.zh.md | 1 | 0 | 0 | 0 | 0 | 0 |
| README.zht.md | 1 | 0 | 0 | 0 | 0 | 0 |
| screenshot-uk.png | 1 | 0 | 0 | 0 | 0 | 0 |
| services | 0 | 0 | 0 | 0 | 0 | 4 |
| specs | 14 | 0 | 0 | 0 | 0 | 0 |
| sst-env.d.ts | 1 | 0 | 0 | 0 | 0 | 0 |
| STATS.md | 1 | 0 | 0 | 0 | 0 | 0 |
| tsconfig.json | 1 | 0 | 0 | 0 | 0 | 0 |
| turbo.json | 1 | 0 | 0 | 0 | 0 | 0 |

Upstream infrastructure that Hordecode cannot run (`infra/`, `sst.config.ts`, `github/`, `STATS.md`, the `stats`/`deploy`/`docs-update`/`opencode` workflows, the translated READMEs, `artifacts/`) is kept at parity on purpose: it is not part of the product, and keeping it identical to upstream makes every port a clean fast-forward for those paths. It is never rebranded or hand-edited. Workflows that upstream deleted are kept in place under the zero-delete rule and show as FORK_ONLY until the maintainer decides otherwise.

## Working rules

1. Before editing any file, look it up in `docs/upstream-map-files.tsv` so the origin of the file is known.
2. A change to a PARITY, LAGGING or FORK_DELTA file carries a reason, a test and one provenance line (the upstream or MiMo file:line it departs from).
3. Check upstream (1.x and 2.x) and MiMo first and prefer their fix when it fits; otherwise Hordecode builds its own. State the expected effect and measure it.
4. A full upstream port, if one is ever made, lands with the `hordecodeBase` bump and a `git merge -s ours <upstream tag>` marker commit. Then regenerate this map.
