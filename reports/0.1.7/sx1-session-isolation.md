# SX1 session isolation per directory

Branch: dev/0.1.7-sx1, base v0.1.6 = fc1c50f59b.
Scope per Addendum 1 (owner, 2026-11-21 10:50 PST): isolation only. Exact directory by
default, server-side guard on every session route, the TUI kv toggle can no longer widen
the list. No administrator mode in SX1.

## Observation

Measured on the owner's database (read-only, 2026-11-21):

- packages/opencode/src/session/session.ts listByProject matched `path = P OR path LIKE
  'P/%'`, so a parent directory listed every subdirectory session. Non-git directories
  share project id `global`, so one TUI in ~/Desktop/developer listed 66 root sessions
  from 9 directories.
- packages/tui/src/context/sync.tsx built the list query from kv
  `session_directory_filter_enabled`; turning the filter off sent `scope: "project"`,
  which listed 173 root sessions from 43 directories.
- Session read/open routes (get, messages, fork, ...) resolved a session by id with no
  directory check, so a res-lab session was opened and continued from the developer TUI.

## Root cause

The directory filter was a client-side listing preference, not an access rule. The
server treated the project (and for non-git trees, the shared `global` project) as the
visibility boundary, and every by-id route trusted the caller's session id. Upstream
opencode 9209c04370 (#24849) introduced the path-prefix list and a setting to disable
it; Hordecode carried that shape unchanged. MiMo Code isolates by exact directory
(`mimocode-v0.1.11/packages/opencode/src/session/session.ts:868-871`,
`mimocode-v0.1.16/session.ts:1110,1151`, `eq(SessionTable.directory, input.directory)`).

## Inventory

### Server routes that list a session

| Route | File | Current access | SX1 action |
| --- | --- | --- | --- |
| GET /session (list) | handlers/session.ts list | client path/scope widens to project | force instance directory exact |
| GET /session/status | handlers/session.ts status | per-instance in-memory status map, not DB-wide | unchanged; note below |
| GET /experimental/session (global list) | handlers/experimental.ts session | listGlobal across projects/directories | restrict to instance directory exact |

### Server routes that read/open/continue/fork/share/revert/prompt/abort/delete/export a session by id

All under packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts:

| Route | Handler | Current check | SX1 action |
| --- | --- | --- | --- |
| GET /session/:id | get -> requireSession | get only | guard |
| GET /session/:id/children | children -> requireSession | get only | guard |
| GET /session/:id/todo | todo -> requireSession | get only | guard |
| GET /session/:id/task | task -> requireSession | get only | guard |
| GET /session/:id/supervisor | supervisor -> requireSession | get only | guard |
| GET /session/:id/diff | diff | none | guard |
| GET /session/:id/message | messages -> requireSession | get only | guard |
| GET /session/:id/message/:messageID | message | none | guard |
| POST /session (create) | create/createRaw | parentID not checked | guard parentID |
| PATCH /session/:id | update -> requireSession | get only | guard |
| DELETE /session/:id | remove | none | guard |
| POST /session/:id/fork | fork | none | guard |
| POST /session/:id/abort | abort | none; missing id returns true | guard when present, keep idempotent missing |
| POST /session/:id/init | init -> requireSession | get only | guard |
| POST /session/:id/share | share -> requireSession | get only | guard |
| DELETE /session/:id/share | unshare -> requireSession | get only | guard |
| POST /session/:id/summarize | summarize -> requireSession | get only | guard |
| POST /session/:id/message (prompt) | prompt -> requireSession | get only | guard |
| POST /session/:id/prompt_async | promptAsync -> requireSession | get only | guard |
| POST /session/:id/command | command -> requireSession | get only | guard |
| POST /session/:id/shell | shell -> requireSession | get only | guard |
| POST /session/:id/revert | revert -> requireSession | get only | guard |
| POST /session/:id/unrevert | unrevert -> requireSession | get only | guard |
| POST /session/:id/permissions/:permissionID | permissionRespond -> requireSession | get only | guard |
| DELETE /session/:id/message/:messageID | deleteMessage -> requireSession | get only | guard |
| DELETE /session/:id/message/:messageID/part/:partID | deletePart -> requireSession | get only | guard |
| PATCH /session/:id/message/:messageID/part/:partID | updatePart -> requireSession | get only | guard |
| POST /tui/select-session | handlers/tui.ts selectSession | get only | PARITY file, not edited; publishing a select event leaks no data and the subsequent open is guarded |
| POST /sync/steal | handlers/sync.ts steal | setWorkspace by id | internal workspace sync, in-process service; note below |
| POST /sync/replay, GET /sync/history | handlers/sync.ts | event store by aggregate id | internal workspace sync; note below |

### SDK / CLI / clients

| Caller | File | Path | SX1 effect |
| --- | --- | --- | --- |
| TUI session list and search | packages/tui/src/context/sync.tsx, component/dialog-session-list.tsx | session.list | server returns only the instance directory |
| TUI `-c` | packages/tui/src/app.tsx | picks newest root from the list | list is already directory-scoped |
| TUI `--session <id>` / `-c --fork` | app.tsx + cli/tui/validate-session.ts | session.get then fork | server refuses a foreign id |
| TUI session dialog open/delete/rename | component/dialog-session-list.tsx | session.get via sync, delete | server guard |
| CLI `run --session` / `--continue` | cli/cmd/run.ts | sdk session.get/fork/list over HTTP | server guard |
| CLI `run --attach` | cli/cmd/attach.ts | validateSession + SDK | server guard |
| CLI `session list` | cli/cmd/session.ts | Session.Service.list in-process | service default becomes exact directory |
| CLI `session delete <id>` | cli/cmd/session.ts | Session.Service.remove in-process | bypasses HTTP guard; open decision |
| CLI `export <id>` | cli/cmd/export.ts | Session.Service.get/listGlobal in-process | bypasses HTTP guard; open decision |
| CLI `session import *` | cli/cmd/session.ts | creates sessions in the cwd | unchanged |
| ACP | packages/opencode/src/acp/service.ts | sdk session.get/messages/list/fork/remove with directory=cwd | server guard |
| Desktop / enterprise / web | SDK clients | session.* | server guard |

### Internal callers that legitimately touch another directory's session

| Caller | How it accesses | Why it keeps working |
| --- | --- | --- |
| Supervisor subagents/peers | session.create({ parentID, directory: cwd }) in-process | child's root ancestor is the parent session; the guard accepts the root ancestor's directory |
| Worktree sessions | child session created with the worktree cwd | same root-ancestor rule |
| Workflow runtime | runs inside its session, service-level sessionID | no HTTP by-id route, unaffected |
| Cron scheduler | fires in the session's own directory, in-process | no HTTP by-id route, unaffected |
| Inbox | sessionID refs, service-level | no HTTP by-id route, unaffected |
| Checkpoint writer / drain | service-level reads/writes by sessionID | no HTTP by-id route, unaffected |
| Advisor | runs inside the session, service-level | no HTTP by-id route, unaffected |
| workspace-routing middleware | Session.Service.get(sessionID) to resolve the target directory | must stay unguarded: it is routing, not user access |
| control-plane workspace removal | Session.remove in-process | administrative in-process operation, not an HTTP route |
| sync handlers | replay/steal/history by session/aggregate id | workspace replication, in-process service |
| Session status map | per-instance in-memory map, populated only by sessions this instance ran | contains no foreign sessions |

## Action

Followed the MiMo exact-directory pattern (Addendum 1), isolation only.

Server:

- `packages/opencode/src/session/session.ts`: `list` defaults `directory` to the
  instance directory and drops the `scope: "project"` escape; `listByProject` uses
  `eq(SessionTable.path, path)` and never `path LIKE 'P/%'`. `list` and `listGlobal`
  pass rows through `classifySessionListing`, so dream/distill roots and the
  checkpoint writer never reach a list surface and stay reachable by id.
- `handlers/session.ts`: one `requireSession` guard (exact directory or the session's
  root ancestor's directory), used by every by-id route; `diff` and `message` gained
  the guard; `remove`, `fork`, `create` (parentID) and `abort` guard before acting;
  `abort` keeps the idempotent missing-id behavior. The requested directory is the
  header/query the caller addressed (decoded), not the routed instance directory,
  because WorkspaceRoutingMiddleware re-targets a by-id request to the session's own
  directory. Directory comparison normalizes `realpath` and trailing separators.
- `handlers/experimental.ts`: the global session list is scoped to the instance
  directory.
- `groups/session.ts`: declared `ApiNotFoundError` on `diff`, `abort`, `create`.

Classifier:

- `packages/core/src/session/visibility.ts`: added `isSystemSpawnedAgent` and
  `classifySessionListing` (agent id from the session row, never the title; a null
  agent stays visible). `classifySession` is unchanged.

TUI:

- `packages/tui/src/util/session-directory.ts` (new): `sessionListQuery` sends only
  the relative path hint, never `scope: "project"`; `latestRootSessionID` requires a
  root and `classifySessionListing`.
- `packages/tui/src/context/sync.tsx`: reads the helper, no kv toggle.
- `packages/tui/src/app.tsx`: `-c` uses `latestRootSessionID`; the kv toggle command
  "Disable session directory filtering" is removed.
- `packages/tui/src/feature-plugins/sidebar/supervisor.tsx` and
  `packages/tui/src/routes/session/dialog-subagent.tsx`: runtime-spawned agents are
  not rows (peers stay conversations), same predicate as the list.

## RV1 rules (report section 7)

| Rule | Status | Where |
| --- | --- | --- |
| 1 exact directory key, normalized realpath | applied | handler normalizeDirectory, service list |
| 2 no subtree match | applied | listByProject exact path |
| 3 child inherits root directory at create | not applied | changes subagent cwd semantics; open decision |
| 4 child reachable from its root's directory | applied | inScope ancestor walk, test (c) |
| 5 `-c` = root + exact directory + non-system agent | applied | latestRootSessionID |
| 6 root-only means root AND user-facing | applied for the flat list | classifySessionListing; null agent stays visible |
| 7 server default explicit (`roots`/`parentID`) | not applied | wire/API change deferred to 0.1.7 by owner |
| 8 one classifier for every surface | applied as one admission predicate | server list, listGlobal, -c, sidebar, subagent dialog, CLI/web via server list; `classifySession` itself unchanged |
| 9 internal sessions never rows, retrievable by id | applied | list filters; get-by-id still works |
| 10 nested, not flattened | unchanged | TUI parent view already nests; no edit needed |
| 11 classification by id, not title | applied | agent id only |
| 12 additive migration of 4 mismatched children / 1 distill root | not applied | no data migration in SX1; open decision |
| 13 red tests (a)-(e) | (a)(b)(c)(d) applied; (e) deferred with rule 7 | test names below |
| 14 do not regress correct surfaces | verified | CLI `session list` and dialog tests stay green |

## Evidence

Red on unmodified fc1c50f59b (tests added first, before the fix):

- `session directory isolation > lists only sessions of the instance directory` fail
- `session directory isolation > ignores client scope and path widening` fail
- `session directory isolation > refuses foreign session routes with a bare not found` fail
- `session directory isolation > scopes the experimental global list to the instance directory` fail
- `session directory isolation > keeps child sessions of an in-directory session reachable` pass (non-regression)
- `session directory list > continue skips system-spawned roots such as dream and distill` fail
- `filterSupervisorList -- behavioral > excludes runtime-spawned agent rows such as the checkpoint writer` fail
- `session directory isolation > hides system-spawned sessions from the list` fail
- `session directory isolation > matches the same directory through a symlinked spelling` fail

Green after the fix:

- packages/opencode: 5188 pass, 0 fail, 5214 tests / 486 files (`bun run test`).
- packages/tui: 427 pass, 0 fail, 428 tests / 87 files.
- packages/core: 1566 pass, 0 fail, 1576 tests / 203 files.
- Per-package typecheck clean for opencode, tui, core.
- Updated to the new contract: 3 tests in `httpapi-session.test.ts`, 2 in
  `session-list.test.ts`, 1 in `tui/test/cli/cmd/tui/sync.test.tsx`.

Full-suite baseline counts on fc1c50f59b were not captured before the first edit; the
red evidence above is the new tests run against the unmodified code.

## Open decisions (not resolved)

1. Administrator mode: not built (Addendum 1). Proposed shape: `--all-sessions` for the
   TUI and `serve`, off by default, never persisted, persistent on-screen marker; the
   guard bypass is server-side and the wire contract waits for 0.1.7.
2. Commit message: brief item 7's "cross-directory access only in admin mode" would
   claim a mode Addendum 1 removed. The owner chose the isolation-only subject
   `fix(session): isolate sessions per directory`; this report records the deviation.
3. Wire/API change (RV1 rule 7): making `roots` the default or requiring `parentID`
   touches the SDK and web client. Deferred to 0.1.7 by the owner; `scope` stays in the
   query schema as an accepted-but-ignored field to avoid SDK regeneration in SX1.
4. Child directory default (RV1 rule 3): defaulting a child's directory to the parent
   changes subagent/worktree cwd semantics. Not changed.
5. Additive migration (RV1 rule 12): the 4 directory-mismatched children and the 1
   distill root are not repaired. No data write in SX1.
6. CLI direct-service paths (`session delete`, `export`, imports) bypass the HTTP guard.
   They run in-process; guarding them belongs to a service-level decision.
7. `?directory=` / `x-opencode-directory` selects the instance. A client that can address
   another instance sees that instance's sessions; this is instance addressing, not list
   widening. Whether remote clients may address arbitrary directories is an owner call.
8. The kv key `session_directory_filter_enabled` is no longer read but is left in users'
   kv files (no data delete).
9. ACP clients that relied on `cwd != session.directory` now receive 404 on get/fork/
   remove/messages. ACP has no admin mode.
10. Dream/distill hiding keys on `Info.agent`, which is written when the prompt runs.
    A just-created dream/distill root can be visible until the first prompt records the
    agent. The historical distill root is caught.
11. `listGlobal` filters after the SQL `limit`, so a page can return fewer than the
    requested size; the cursor still advances from the last returned row.
12. The guard normalizes realpaths, but stored rows keep their original spelling. A
    historical row written under a different spelling than the instance may not list.
13. `classifySessionListing` was added instead of changing `classifySession`, because
    the root guard in `classifySession` protects a real user root with a historical
    writer row. If the owner wants literally one function, that is a refactor decision.

## SX1b: workflow, sync and tui by-id routes

Follow-up on the same branch after the coordinator audit of 9d951b4ac1.

### Action

- Extracted the SX1 guard to `handlers/session-access.ts` (new FORK_ONLY file) so
  every handler uses one implementation: `requireSession`, `inScope`, realpath
  normalization, decoded header/query directory. `handlers/session.ts` now imports it.
- `handlers/workflow.ts`: `GET /workflows?sessionID=` calls `requireSession` before
  the runtime lookup; `groups/workflow.ts` declares `ApiNotFoundError`.
- `handlers/tui.ts`: `POST /tui/select-session` calls `requireSession` instead of a bare
  `session.get`. This is a PARITY file; the one-line guard is a named deviation from
  FORK-RULES "PARITY never hand-edited" (R3.4), required by the coordinator audit.
- `GET /sync/history`, `POST /sync/replay`, `POST /sync/steal` are left unguarded:
  they are the workspace replication/warp protocol, not user access. Proof:
  `control-plane/workspace.ts:330` pulls history from a target for sessions owned by a
  workspace; `:674` replays a session's events into a remote target; `:698` steals the
  session into that target. A local target short-circuits without HTTP (`:646`). The
  session being warped lives in the host's directory, so a directory guard would break
  the warp. Open decision below.

### Evidence

Red before the fix (tests added first):

- `session directory isolation > refuses to list workflows of a foreign session` fail
- `session directory isolation > refuses to select a foreign session in the tui` fail

Green after the fix:

- packages/opencode: 5190 pass, 0 fail, 5216 tests / 486 files (`bun run test`).
- packages/opencode typecheck: exit 0.
- Updated `httpapi-workflow.test.ts` (the list test now creates a real session, because
  a non-existent id is a 404 by contract).

### Open decisions

14. `GET /sync/history` with an empty payload still returns every aggregate's events, and
    `POST /sync/replay`/`POST /sync/steal` accept a session from another directory. They
    are the warp protocol (`control-plane/workspace.ts:330,674,698`) and carry workspace
    context (`replay` uses `strictOwner`), but `history` has no workspace requirement.
    Guarding them needs a workspace-identity contract, not a directory check.
15. The `handlers/tui.ts` PARITY edit is a deliberate one-line deviation; if the parity
    refresh regenerates that file, re-apply the `requireSession` call.

SX1b DONE


