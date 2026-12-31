# WIRE2 live probes (opt-in e2e, not part of `bun test`)

These probes boot an installed hordecode binary (the version is read at run time) against a
scratch HORDECODE_HOME and a local mock provider. They never reach a real model and never write
to /tmp. They are a manual regression guard for the WIRE1 rows, not part of the package suite:
the full set took about 9 minutes on 2026-12-06 (0.1.7-rc14), and every probe needs the
installed binary, so the package suite would be slowed unreasonably.

## Run

```sh
TMPDIR=/path/to/scratch \
  python3 packages/opencode/test/wire2/run_probes.py all
```

One probe: `python3 run_probes.py mcp_modes`.

## Environment

- `TMPDIR` (required by lab rules): the scratch root defaults to `$TMPDIR/wire2`.
- `WIRE2_ROOT`: override the scratch root.
- `WIRE2_BIN` (or `HORDECODE_BIN`): binary under test; default
  `~/.hordecode/bin/hordecode`.
- Results: `$WIRE2_ROOT/evidence/results_all.json`; logs under `$WIRE2_ROOT/logs`.

## Verdicts on 0.1.7-rc14 (2026-12-06)

33 LIVE, 1 DEAD: the automatic subagent wait reminder, a MiMo v0.1.16 orchestrator feature that
does not fit the 0.1.12-based supervisor. The feature and its probe were removed afterwards, so the
set now has 33 probes. The installation probe used to pin
0.1.7-rc13 in its fixture; it now reads the installed version and no longer fails on a version
bump.

## Probes added for 0.1.7-rc16 (2026-12-06)

Eight G probes cover the merged RC16 changes: `g1_checkpoint_active_supervisors` (SUBWAIT),
`g2_no_auto_wait_reminder` (auto-wait revert), `g3_supervisor_spawn_default` (SUPMAP),
`g4_parent_cancel_child` and `g5_supervisor_route_child` (SUPCANCEL),
`g6_child_task_root_board` (TASKBOX), `g7_workflow_validation` and
`g8_harness_skills_gate` (HARNESSMAP). `g9_history_live_index` (HISTLIVE) was added after the
RC16 run. The set now has 42 probes; the full set was LIVE 41/41 on 0.1.7-rc16 before G9.

## Probes added for 0.1.7-rc17/rc18 (2026-12-06)

Three probes cover SWEEPFIX-A/B: `g10_child_cwd_inherit` (a spawned child reads inside the
parent's changed directory), `g11_tree_always_reply` (an `always` reply clears a pending child
bash ask and the child executes), and `g12_child_task_route_root` (GET /session/<child>/task
returns the root board). The set now has 45 probes.

## Session-tree probes (`probes_session_tree.py`)

Six probes (ports 21001-21061, registered via `PROBES.update(EXTRA_PROBES)`):

- `h1_mcptree`: a child inherits the tree's deferral state and the parent-loaded MCP tool.
- `h2_d5revert`: reverting the parent undoes a child's edit and the revert response diff names it.
- `h3_d6fork`: a fork clones the child and remaps references.
- `h4_d8move`: moving a parent moves its children.
- `h5_u6read`: not reachable through the public API (only the read-only ask path creates a
  context "full" child), so it is kept out of the verdict.
- `h6_u1u5`: a peer child is not auto-archived after idle; a latched child is not woken by a
  grandchild completion report but is woken by a parent agent `supervisor` send.

Run a single probe with `python3 run_probes.py h1_mcptree`; `mcp_stdio.py` reads `MCP_TOOL_COUNT`
(default 1) to expose a larger catalog for the deferral check.

## Runtime probes (`probes_runtime_fixes.py`)

Six probes, each run alone and never in `all`:

- `h7_shellexit`: the bash result states a non-zero exit code.
- `h8_wfstatus`: a finished workflow reports its real status and a finished child's notification
  carries no `Status: unknown`.
- `h9_cost`: the session route exposes the parent and child costs the sidebar and footer sum.
- `h10_memx2f`: `scope=sessions` defaults to the current project and tolerates a trailing slash.
- `h11_memx3`: a child's `memory_session` roots at its root session and episodic search stays
  project-scoped.
- `h12_acp`: a subagent permission ask reaches the ACP root session.

The mock's `done(body_text=None)` accepts the text argument that the supervisor scenarios pass.
