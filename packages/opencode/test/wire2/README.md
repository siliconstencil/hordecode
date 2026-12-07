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
