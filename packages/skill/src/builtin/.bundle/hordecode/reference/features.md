# Hordecode feature catalog

Every Hordecode feature: what it is for, how to use it, how to enable, disable or tune it. Read the section you need.

Written from the source tree (tool definitions, config schema, command registry, flags). Config files are
`hordecode.json` or `hordecode.jsonc` (project or global config directory; `.hordecode/` first, `opencode.json` also
works). Hordecode watches the config files: a saved edit applies from the next turn without a restart (the session status reports which keys changed; set `HORDECODE_DISABLE_CONFIG_WATCH` to turn this off). Environment variables still need a restart. Environment
variables start with `HORDECODE_` (the older `OPENCODE_` name is a fallback; an explicit value wins, even `0`).
`HORDECODE_HOME` must be an absolute path.

Table of contents: 1 Memory and recall; 2 Long-work continuity; 3 Agents and delegation; 4 Pipelines and automation;
5 Skills; 6 Budget, usage and notices; 7 Interface helpers; 8 Guardrails and safety; 9 Reliability; 10 Storage and
operations; 11 Configuration and environment; 12 Tools and CLI.

---

## 1. Memory and recall

### 1.1 Memory tools

- What for: keep facts that outlive one session: decisions, preferences, how a project works.
- When: the agent searches before it answers a question about earlier work, and records durable changes as they happen.
  You can ask for either in plain words ("remember that ...", "what did we decide about ...").
- Tools (8):
  - `memory`: search. Params: `query` (required), `scope` (`global|projects|sessions|cc|episodic`), `scope_id`, `type`,
    `limit` (default 10). With no scope it searches the current project plus global memory.
  - `memory_add`: `type`, `body` (required); optional `scope` (default current project), `scope_id`, `fingerprint`. Add-only:
    the same body twice makes two rows.
  - `memory_update`: `id` (one row), `body` and/or `type`.
  - `memory_forget`: `id` (one row), `mode` `archive` (default, moves the file to `memory/.archive/` with a sidecar) or
    `hard`; `dry_run`; `reason`; `confirm_foreign` (needed for global or foreign rows). Every removal asks you first and has
    no "Allow always".
  - `memory_dump`: list entries, `limit` (default 50, max 200), `offset`, `scope`, `scope_id`, `type`. Read-only.
  - `memory_gc`: removes index rows for exact duplicates, orphaned edges and retention sweeps; never deletes markdown files.
  - `memory_session`: save a session episode: `summary` (required), `decisions`, `problems`, `next_steps`, `checkpoint_ref`.
    Search it with `memory` and `scope=episodic`.
  - `memory_status`: counts by scope and type, vector count, last reconcile, embedding state and model, rerank state
    (`disabled|idle|loading|ready|unavailable`) and `rerankModel`.
- Where files live: `<data>/memory/global/`, `<data>/memory/projects/<project>/MEMORY.md` (plus `MEMORY-<topic>.md`),
  `<data>/memory/sessions/<session>/` (`checkpoint.md`, `notes.md`, `tasks/<id>/progress.md`). A directory that is not a git
  project has its own `dir-<hash>` project memory.
- Config: `memory.disable_write` (default false) stops all memory writing: checkpoint, MEMORY.md, notes, progress files and
  automatic dream/distill. Existing memory stays searchable. `memory.cc_index` (default false) also indexes Claude Code
  memory under scope `cc` (read-only; it can expose personal notes to every agent on the machine, so keep it off unless needed).
- Move memory when a project id changes: `horde memory migrate-project <oldID> <newID>` prints the plan; add `--apply` to run it.
- Limits and failures: `memory_dump` and session or episodic search without a `scope_id` return only the current project plus
  global; writes to `projects` accept only the current project id; `cc` is read-only; plan mode cannot use `memory_forget`;
  when two Hordecode windows write the same memory file the writes are serialized, so no update is lost. Shell commands that
  name the memory directory or run inside it hold the same root lock exclusively, while the file tools (`write`, `edit`,
  `apply_patch`) and the memory service hold it shared plus a per-file lock; a writer that waits more than 10 s fails with
  "timed out after 10s waiting for the memory file lock on <path>; another writer is active. Retry." A write that
  `memory.disable_write` blocks returns "memory writing disabled via memory.disable_write".

### 1.2 Hybrid recall (RAG)

- What for: find memory by meaning as well as by word.
- Default: keyword search (SQLite FTS5, BM25), on every platform, no download. Queries are OR-joined and ranked; punctuation is
  dropped; common-word-only hits are cut by a score floor (`checkpoint.memory_search_score_floor`, default 0.15, 0 keeps all).
  Chinese characters are segmented one by one; Korean and Japanese kana are searched by whole words.
- Semantic search: `memory.embedding: true` (default false). The first use downloads the embedding model once (about 133 MB)
  into `<cache>/models`; recall stays keyword-only until it is ready, then fuses keyword and vector rankings (Reciprocal Rank
  Fusion, entity boost, MMR diversity). Runs on-device on Linux (glibc, x64 and arm64), macOS on Apple silicon and Windows
  (x64 and arm64) [C: build script]. `memory_status` shows the mode and vector count; `horde debug embedding-check` verifies
  the pipeline in the installed binary.
- Short hits come whole: a hit body up to 1200 characters (about 300 tokens; covers 97% of free, concept, learning, lesson
  and rule records) is returned as the snippet, so no follow-up Read is needed; the tool text says short bodies come whole.
  Longer hits get an excerpt: the 600-character window around the best query match, or the head when there is no lexical
  match. Measured on a replay of 428 field searches (2,880 hits): 38% of hits are short, +188 bytes (about 47 tokens) per
  search; worst case 10 hits x 1200 characters.
- Low-confidence flag: with embeddings on, when the query's best cosine is below 0.66 and lexical coverage is below 0.5,
  search sets `lowConfidence: true` in tool metadata and replaces the "authoritative" line in the tool output with a
  caution to verify and widen the search. Hits, ranking and the distance gate are unchanged. The best cosine is taken over
  the searched scope and type only; the second scan runs only when lexical coverage is already below 0.5. Measured: 4 of 4
  weak searches were flagged.
- Model files and reuse (both `memory.embedding` and `memory.rerank` models): each pinned file is identified by size and
  hash (sha256). A matching file already in `<cache>/models` is reused; the result is remembered in a `.ok` marker while
  size and modification time stay unchanged. Before downloading, Hordecode looks for a matching copy under
  `<cache>/models/<repo>`, in the transformers package cache beside the binary and in every Hugging Face hub snapshot
  (`HF_HUB_CACHE`, else `HF_HOME` or `~/.cache/huggingface/hub`), and links it or copies it where links are refused. Only a
  missing or non-matching file is fetched, with a 10 minute timeout and 2 attempts per file; the download writes
  `<file>.partial-<pid>`, checks the hash, then renames atomically. Partial files of processes that are gone are removed.
  Measured requests: present and matching 0; missing 1 per file then 0; same size wrong content 1; left partial 1
  (re-downloaded); matching copy elsewhere 0; non-matching copy elsewhere 1 per file (the other copy is untouched);
  checksum mismatch 2 with the old file kept and no partial left; server error 2.
- Model key trust: `memory.embedding` and `memory.rerank` in a project config outside every trusted root are dropped; user
  config, environment content, managed policy and trusted projects may set them (section 8.5).
- Tips for the agent (shipped in the tool text): search with 1-3 distinctive terms; a hit is authoritative unless the
  low-confidence flag is set; for an exact literal (port, path, command) use the `history` tool, which holds the original
  messages.

### 1.3 Rerank (opt-in)

- What for: reorder the top memory hits with a local cross-encoder so a note that answers the query ranks first. Works with
  or without `memory.embedding`.
- Turn on: `memory.rerank: true` (default false). Model: `Xenova/bge-reranker-base` (int8 ONNX port of BAAI/bge-reranker-base,
  MIT; license note `docs/licenses/bge-reranker-base.md`), pinned revision. The model and tokenizer download once (296 MB
  total: 279,301,077 + 17,098,079 bytes) into `<cache>/models`; the two small config JSON files are written locally.
- What it does: scores the top 10 hits one query-passage pair at a time (the note's head plus the 150-character window
  around the query match), reorders them, and keeps the score column monotonic. It fails open: while the model is
  downloading, missing or unavailable, on a load or scoring error, or after a 2 s cap, the search keeps its own order. The
  cap is checked between pairs and can stop a pair already being scored; it did not fire in 550 measured searches.
  `memory_status` shows `rerank` (`disabled`, `idle`, `loading`, `ready`, `unavailable`) and `rerankModel`.
- Runtime: the model loads in a worker thread shared with embeddings (boot stall 549-980 ms -> 16-31 ms). Warm-up starts at
  instance boot, a search lazy-loads when needed, and the model is released after 5 idle minutes (reload 1.16 s). Each
  process keeps its own copy in memory. Model downloads are serialized across processes by a lock with a 10 minute limit
  and 2 attempts per file; a partial file is re-downloaded from the start, and a file that fails checksum or download
  marks the reranker unavailable for that process. The app shows a notice on download start and on failure.
- Cost measured: +0.36 to +0.53 GB resident memory per searching process while loaded (reranker alone: 90-92 MB at start,
  701-728 MB loaded, 136-137 MB after release; compiled serve 872-888 MB before and 890-893 MB after). Warm whole search
  p50/p95, off -> on: keyword 160/273 -> 516/881 ms (main), 173/330 -> 538/760 ms (long); hybrid 162/252 -> 480/679 ms
  (main), 227/464 -> 596/1089 ms (long). Rerank step alone p50/p95/p99/max 350/531/713/977 ms; cold first search
  1017-1132 ms (off 88-127 ms); warm-up load 1.13-1.18 s. Retrieval top-1, off -> on: keyword hold-out 50 36 -> 42, tune 50
  28 -> 41, long 40 32 -> 32; hybrid hold-out 50 41 -> 44, tune 50 42 -> 43, long 40 18 -> 25; fresh 40 queries 20 -> 33.
  Agent scenarios: correct answers tied (long 6/6 both, short 5/6 both), fewer tool calls (long 33.3 -> 26.7, short
  41.7 -> 32.0), cost per job $0.0197 -> $0.0167 (long) and $0.0164 -> $0.0160 (short), n=3.
- Trust: an untrusted project config cannot turn `memory.rerank` or `memory.embedding` on; see section 8.5.

### 1.4 Trajectory history (`history` tool)

- What for: recover exact wording, commands and tool output from earlier turns, across sessions of the project.
- Params: `operation` `search` (FTS over text and tool bodies; needs `query`), `around` (needs `message_id`; `before`/`after`
  default 5), `get` (needs `part_id`; `offset`, `length` default 4000, max 8000). Filters: `scope` (default project),
  `session_id`, `kind`, `tool_name`, `time_after`, `time_before`; `limit` default 10, max 50.
- Config: `history.kinds` chooses which part kinds are indexed (default: user and assistant text, tool input, tool errors; add
  `reasoning` or `tool_output` for more recall at the cost of database size).

### 1.5 Dream

- What for: consolidate a project's memory from its memory files, checkpoints and the raw trajectory into durable notes.
- Use: `/dream [focus or constraints]` runs one pass now. Automatic: `dream.auto: true` (default false) runs at the end of a
  root session when at least `dream.interval_days` (7) days and `dream.session_interval` (5) root sessions have passed since
  the last run. Caps per run: `dream.token_cap` 200000 tokens, `dream.wall_time_ms` 900000 (15 min).
- Scope: the run receives the project directory, the sessions of the last 7 days, their checkpoint and notes files, and the
  project and global memory files. It reads only inside that scope, writes to project memory, and cannot change global memory
  or the database. It is skipped while `memory.disable_write` is true.
- Failure: a failed run shows a notice and schedules its next attempt.

### 1.6 Distill

- What for: turn workflows you repeat into skills, subagents or commands.
- Use: `/distill [focus]`. Automatic: `distill.auto: true` (default false), `distill.interval_days` 30,
  `distill.session_interval` 10, same token and wall caps as dream. It inventories existing skills, agents and commands first and
  creates only high-confidence missing assets; new skills go under `<project>/.hordecode/skills/<name>/SKILL.md` [I: path from
  the existing site text, not re-read in the agent prompt].

---

## 2. Long-work continuity

### 2.1 Checkpoints

- What for: the session keeps its own summary so a long session does not lose decisions, rules, finished files or
  preferences.
- How it works: a hidden writer child session writes `checkpoint.md` (plus `notes.md`, task `progress.md`). It runs when
  context fill crosses thresholds, and on idle after at least 3 user turns or 2 tool calls (30 s debounce). Large deltas are
  written in sequential calls; the watermark advances only after each write. Writer, dream and distill sessions are hidden from
  session lists; their cost counts toward the session.
- Visibility: normal writer work is only logged; a note appears when work could not be saved or `checkpoint.model` is wrong.
- Config: `checkpoint.model` (`provider/model`; default the session's model; a rejected model falls back once to the session
  model), `checkpoint.thresholds` (percent or tokens, for example `["40%","100K"]`; defaults depend on the window: 20/40/60/80%
  up to 200K, 10% steps to 90% up to 500K, 5% steps above; none below 25K), `checkpoint.reserved` (13000),
  `checkpoint.fork` (false; true forks the parent's prefix for cache reuse on providers with cache breakpoints),
  `checkpoint.push_caps.*` (token caps for each rebuild section, for example `checkpoint` 11000, `memory` 10000, `global` 6000,
  `notes` 6000, `recent_user` 16000), `checkpoint.task_archive_days` (7).
- Writer tool set: `read`, `write`, `edit`, `glob`, `grep`, `task` only.
- A one-shot `horde run` waits for an in-flight writer (up to its 10 minute limit) before exiting.

### 2.2 Rebuild

- What for: after a context overflow, continue from the checkpoint instead of forgetting or restarting.
- Use: automatic on provider-signalled overflow; `/rebuild` does it now (frees context, keeps recent messages). After an
  overflow a stale checkpoint is refreshed and a writer starts before the rebuild. If a rebuild cannot cover the overflow
  window, Hordecode compacts instead. With `memory.disable_write: true` a rebuild falls back to compaction.
- What survives: in a real-model run, decisions, rules, finished files and preferences stated during the work were kept 4 of 4
  through an overflow rebuild, through compaction and through a hard kill and resume; a brand-new session found earlier project
  facts by searching memory 3 of 3 [M: changelog].

### 2.3 Compaction and the window guard

- What for: keep the working context inside the model window.
- Use: automatic; `/compact` (alias `/summarize`) runs it now. A prompt sent during compaction is still answered; a failed
  compaction restores the previous boundary and shows a notice.
- Config: `compaction.auto` (true), `compaction.prune` (true; prunes old tool outputs), `compaction.tail_turns`,
  `compaction.preserve_recent_tokens`, `compaction.reserved`, `compaction.max_context` (compact earlier: `300000`, `"300K"`,
  `"50%"` or a per-model map; it can only lower the trigger), `compaction.timeoutMs` (600000; on expiry the boundary is rolled
  back with a notice).
- Failure: a model whose window cannot hold the system prompt and tools stops the turn with a clear error after repeated
  overflow instead of retrying forever. `/context-limit` (palette: Set context limit) sets a lower working limit.

---

## 3. Agents and delegation

### 3.1 Modes (Tab switches)

- `build` (default, all tools under permissions), `plan` (no edit tools; `plan_enter`/`plan_exit` ask you before switching),
  `harness` (disciplined pipeline), `research` (research pipeline). Opt-in: `max` (`experimental.maxMode`), `orchestrator`
  (`experimental.switches.orchestrator` or `HORDECODE_EXPERIMENTAL_ORCHESTRATOR`).
- `default_agent` picks the start agent (a visible primary agent; an unknown, hidden or subagent name is an error that names it; the full screen then starts on its first agent).
- Max mode: runs `experimental.maxMode.candidates` (default 5) candidate steps in parallel, a judge picks one, only the winner runs.
  The judge sees the user's request and the candidates. A candidate that repeats itself is dropped. If the judge names none, the first candidate runs and
  the step says "no judgement". Every candidate and the judge are paid calls.

### 3.2 Supervisor tool (subagents)

- What for: delegate investigation, review or implementation to subagents that run in their own child session while you keep
  working. Use `explore` for read-only discovery and `general` for full-capability work.
- Actions (inside an `operation` object): `spawn` (background, the default; returns `supervisor_id`), `run` (blocks; for a tiny
  lookup the next step needs), `status`, `wait` (default timeout 10 minutes; a timeout does not cancel), `cancel`, `send`
  (fire-and-forget message to another supervisor's inbox), `models` (configured models usable as `model`).
- Fields: `description`, `prompt` (the subagent's only briefing), `subagent_type` (default `general`), `model`, `context`
  (`none` default, `state` injects checkpoint summaries), `task_id` (bind findings to a task id returned by the `task` tool),
  `supervisor_id` (resume that subagent with a new prompt in its own session), `timeout_ms`.
- Limits: nesting `subagent_depth` (default 3, max 8; 1 stops subagents from spawning subagents), concurrency
  `supervisor.max_subagents` (default 8, max 16). A refused call names the limit and the key to raise.
- Models: a literal `provider/model` chosen in a call stays on the session's provider unless
  `supervisor.allow_cross_provider_models` is true; model groups and agent models from your config cross providers freely.
- Restrict tools: `agent.<name>.tool_allowlist: ["read","grep","glob"]` limits an agent to those tools (`invalid` and
  `mcp_tool_search` always stay). `provider.<id>.only_configured_models: true` hides models you did not list.
  Your own OpenAI-compatible endpoint (a local server too), in the global `hordecode.jsonc`, then `"model": "local/my-model"`:
  `"provider": {"local": {"npm": "@ai-sdk/openai-compatible", "options": {"baseURL": "http://127.0.0.1:8080/v1", "apiKey": "x"}, "models": {"my-model": {"limit": {"context": 128000, "output": 8192}}}}}`.
- Results: when a spawned subagent ends, its result reaches the parent's inbox and wakes it. Cancelling a parent cancels every
  descendant. Sidebar and footer totals include subagent cost and tokens. A restart marks orphaned running rows
  `orphaned: owner process exited`; resume them with `run`/`spawn` and their `supervisor_id`.
- Interrupted runs: when a `horde run` or `horde serve` process exits on SIGINT/SIGTERM, its running tool parts become error
  (`Tool execution aborted`, metadata `interrupted`), its session run rows become idle, and its pending or running supervisor
  rows become idle with last outcome `cancelled` and open stuck events resolved. Serve stops tracked shell process groups and
  exits 130 or 143 within a 10 s deadline; a second signal exits 1 at once. At the next boot, run-state rows owned by a
  dead process (pid gone or heartbeat stale) are swept, and supervisor rows the dead owner left pending or running are
  settled as idle with last outcome failure so a resume does not wait on them; rows owned by a live instance are untouched.

### 3.3 Session tool (child sessions)

- What for: coordinate many independent tasks as full sessions, each with its own mode, model, task panel and memory. Primary
  agents only.
- Actions: `create` (`task`; optional `mode` build|plan|harness, `model`, `title`, `dir`, `topic`, `isolate` for its own git
  worktree), `send` (also resumes a finished child), `list`, `status` (progressing, stalled or terminal), `join` (wait for
  several children, optional `timeout` ms), `switch`, `cancel` (`force` discards a worktree with unmerged work), `merge`
  (`into` branch; asks permission), `ask` (one-shot read-only question over a frozen snapshot), `setmode`, `approve`,
  `grant-approval` (target a child or `all`), `dashboard`.
- Worktrees: an isolated child's worktree is removed on cancel only when it holds no uncommitted or unmerged work; otherwise the
  output says how to merge or force.

### 3.4 Fleet dashboard

- `session dashboard` prints one row per child: session, liveness (progressing, stalled after 5 minutes without activity, idle,
  failed, cancelled), age, turns, mode, worktree (`branch (+ahead) @ dir` or `shared`), title, plus a summary line
  `Fleet: N total ...`. The TUI sidebar Subagents panel shows live status and ages finished rows out after 60 seconds.

### 3.5 Inbox and `send`

- Messages between supervisors and sessions are durable rows. The receiver sees `<inbox from=... sent_at=...>` at the start of
  its next loop iteration (up to 100 messages per turn); rows are collected after 7 days. A cancelled child can be woken again by
  `send`. Failed or blocked children are named in the parent's notification.

### 3.6 Peer messaging

- What for: let Hordecode instances on one machine (sharing one data directory) talk to each other.
- Turn on: `peer.enabled: true` (default false); choose who may deliver with `peer.accept` (`off` default,
  `same-directory`, `allowlist`) and `peer.allowlist` (absolute directory, or an instance id for direct admission). The first
  message from an unknown instance in a listed directory is held for approval.
- Tools: `peer_send` (`session` receiver id and `message` up to 16 KiB; `to_instance` or `to_directory`; optional `message_id`
  for idempotent retries, `reply_to`, `conversation_id`, `hop` 0-3, `ttl_ms` up to 24 h), `peer_receipt` (`message_id`).
  CLI: `horde peer list|send|receipt|sweep`. TUI: `/peers`.
- `session ask` versus peer: `session ask <id> <question>` needs no `peer.enabled`; it answers from a read-only copy of
  that session's history in your own process, never starts a turn there, follows `peer.inbound` for another session tree,
  and leaves a note with question and reply in the target session. Use `peer_send` when the other agent itself must act.
- Limits: 16 KiB text, 3 hops, 10 sends per minute (burst 20), 100 queued per sender, 24 h time to live. A refused send names the
  reason (`text-too-large`, `hop-exceeded`, `rate-limit`, `queue-full`). Received text is untrusted data in a fixed envelope;
  slash commands inside it do nothing and a peer message never counts as consent: in a peer-started turn earlier "allow always" choices do not apply, your config permission rules still apply, anything they leave as ask goes to a person (skip-all and `run --auto` do not answer it), and an "always" answer there does not persist.
- Delivery: each process polls `PRAGMA data_version` every 100 ms (250 ms table-signature fallback) and drains queued rows
  only when another connection committed. A sweep runs every minute: it expires rows, requeues stale claims, releases held
  first-contact rows once the sender is allowlisted, and re-addresses queued or held rows for a dead instance in the same
  directory to the live instance. `requeued` counts every row the sweep made deliverable; because a process's own writes
  do not move `data_version`, the poller drains on the same probe when `requeued` is above 0. Idle cost is unchanged: one
  probe statement per 100 ms and one small sweep transaction per minute, no extra statement while idle. Measured: before
  the fix a message to a restarted receiver was not delivered in 210 s (2 of 2 runs); after the fix 2 of 2 delivered. With
  a second receiver instance already running: before 0 delivered after 250 s, after 2 of 2 delivered within 110-120 s.
- Dedup and replay: a send is deduplicated on the stable sender identity (session id `ses:<session>`, or directory
  `dir:<directory>` for a session-less send), the receiver session and `message_id`; a repeated send returns the existing
  row with `duplicate: true` and writes a `dedup` audit row. Delivered peer messages use a reserved id per queued row
  (`msg_peer_<row id>` and `prt_peer_<row id>`), so a replayed drain updates the same message instead of adding another
  copy. Stale instance heartbeat rows are pruned after their retention window.

### 3.7 Task board and todo

- `task` tool (shared, durable board visible to subagents; ids `T1`, subtasks `T1.1`): `create` (`summary`, optional `parent_id`),
  `list`, `get`, `start`, `block`/`unblock`/`done`/`abandon` (each needs a non-empty `event_summary`), `rename`. Use it for work
  with 3 or more steps, work that spans turns, or work another agent must see. Done and abandoned tasks leave the default list
  after `checkpoint.task_archive_days` (7); rows are kept.
- `todowrite`: the agent's own session checklist (disabled for subagents by default).
- Task gate: before the main agent stops, open or in-progress tasks produce up to three reminders to finish or abandon them;
  then the stop is allowed.

---

## 4. Pipelines and automation

### 4.1 Workflow tool

- What for: run a deterministic multi-agent script instead of prompting each step.
- Operations: `run` (by `name` for a built-in or a saved `.hordecode/workflows/<name>.js` / `.claude/workflows/<name>.js`, or an
  inline `script` starting `export const meta = { name, description }`; `async: true` returns a `run_id`), `status`, `wait`,
  `cancel`, `resume`. Script primitives: `agent()`, `parallel()`, `pipeline()`, `workflow()` (child run), `readFile`, `writeFile`,
  `glob`, `exists`, `phase`, `log`, `args`. File access is scoped to the workspace.
- Built-ins: `deep-research` (args: `question`, `depth` quick|standard|deep, `context`), plus `fact-check`,
  `research-experiment` and `harness`.
- Config: `workflow.maxConcurrentAgents`, `workflow.maxDepth` (8), `workflow.maxLifecycleAgents` (1000 per run),
  `workflow.scriptDeadlineMs`. Switch: `HORDECODE_EXPERIMENTAL_WORKFLOW_TOOL` (on). `/workflows` lists runs; Escape there only closes
  the list. Interrupting the turn (Esc twice in the prompt) cancels a running workflow and reports `Workflow <name> cancelled
  because the turn was aborted`.

### 4.2 Harness mode

- What for: work where "done" must mean verified: every task is routed through plan, TDD, debug, review and verify skills.
- Use: switch to the `harness` agent with Tab. 16 skills (`harness:*`: ask, brainstorm, debug, deliberate, eval, execute,
  feedback, merge, parallel, plan, report, review, subagent, tdd, verify, worktree). In a full pipeline run each phase
  writes evidence under `.hordecode/harness/evidence/<run-id>/` and the agent runs `harness-gate.sh`, which fails when the evidence is
  missing or empty. The agent starts the pipeline and the gate itself: Hordecode does not block a task that skips them. The built-in
  `harness` workflow has its own merge check (review ready, no critical finding, tests passed) and does not use the gate script.
- Config: `harness.docs` (default `docs/harness`), `harness.docs_absolute` (false), `harness.triage` (false; lets a one-file
  mechanical edit skip brainstorm, plan and TDD). `HORDECODE_DISABLE_HARNESS_SKILLS` removes the bundle.

### 4.3 Research mode and `/deep-research`

- What for: investigation and cited reports rather than code changes.
- Use: the `research` agent runs nine stages (ask, scope, plan, gather, verify, filter, synthesize, decide, eval); each writes
  to `findings/<run-id>/`, and the agent runs `research-gate.sh`, which fails on missing evidence or unsupported citations. As in harness
  mode the agent runs the gate, Hordecode does not enforce it. `/deep-research <question>` asks 2-3 clarifying questions if needed, then runs the
  `deep-research` workflow (parallel web research, one cited report, an independent review that checks every citation, one fix round; the fixed report is not
  reviewed again; it does not use `research-gate.sh`). Long runs hold the turn for their full
  duration.

### 4.4 Cron and loops

- What for: reminders, polling, recurring prompts.
- Tool `cron` (inside `operation`): `schedule` (`cron` five fields, `prompt`; recurring unless `one_shot: true`; `durable: true`
  persists across sessions; `timezone` IANA; `permanent` keeps a recurring job past 7 days), `loop` (`delay_seconds` clamped
  60-3600, `prompt`; session-only; ends 7 days after arming), `list`, `get`, `delete`, `rename`. `/loops` lists active jobs;
  `/loops cancel <id>`.
- Rules: jobs fire only while a Hordecode process for the project is running and the session is idle; fires queue at "later"
  priority so your input is never preempted; a missed durable one-shot fires once at your first turn after reopen
  (it needs a session to run in; until then the sidebar and `/loops` show it armed with its past time). Shell commands in scheduled jobs
  need your approval. A failed run retries 3 times (60, 300, 900 s) with a notice. Config: `cron.timezone`;
  switch `HORDECODE_EXPERIMENTAL_CRON` (on).

### 4.5 `/goal`

- What for: let the agent keep going until a stop condition is true.
- Use: `/goal <condition>`; the session's own model (not a stronger one) judges the transcript after each stop and either accepts, rejects with a reason (the
  agent continues) or declares the goal impossible. At most 12 continuations. `/goal clear` aborts.
  A turn that ends in an error, a refused permission or a spend limit is not judged. If the judge cannot answer, the turn stops, the goal is kept and is
  checked after the next message. A goal survives a restart. Each check reads the whole transcript; its cost is counted in the session cost.

### 4.6 `/contract`

- What for: an acceptance contract: the work is accepted only when criterion commands pass.
- Use: `/contract <objective> ;; <criterion command> ;; ... [;; protect: <path>] [;; unattended] [;; no-baseline] [;; cap: wall|tools|cost ...]`;
  `/contract status`; `/contract clear`. Each criterion runs once at arm time to record a test-count baseline (bun test, jest,
  vitest, pytest, cargo test, go test); a later run with fewer tests fails. Only the user-typed command arms a contract.
- Config defaults (all off unless noted): `contract.max_wall_ms`, `contract.max_tool_calls`, `contract.max_cost_usd`,
  `contract.checkpoint` (false; pins a git ref `refs/hordecode/contract/...`), `contract.baseline` (true),
  `contract.unattended` (false). A breached cap ends the contract as blocked.

---

## 5. Skills

- `skill` tool loads a skill by name; `skill_search` (query) finds skills by name, alias and BM25 relevance and auto-loads a
  high-confidence match. 23 built-in skills ship (for example `arxiv`, `deep-research`, `skill-creator`, `pdf-official`,
  `drive-hordecode`, `loop`, `evolve`); extracted once per data root.
- Add your own: `SKILL.md` in `.hordecode/skills/<name>/` (project) or the global config directory; extra paths in
  `skills.paths`. Frontmatter `disable-model-invocation: true` keeps a skill out of the model's list and search while you can
  still invoke it.
- The catalog is delivered once per session as a user-turn entry; later turns send only changed skills, so editing a skill keeps
  the cached prompt prefix. `skill.list_description_max` shortens descriptions in the list.
- Search floor: description matches must score at least `HORDECODE_SKILL_SEARCH_MIN_SCORE` (default 0.65, score range
  0-1); exact name or alias mentions are always kept (score 1). The result list is capped at 3. Calibration measured (floor ->
  rule calls with results (loaded) / field searches with results (loaded)): 0.55 -> 105 (2) / 76 (36); 0.60 -> 64 (1) / 65
  (35); 0.65 -> 7 (1) / 47 (32); 0.70 -> 1 (1) / 35 (28). At 0.65, 63 of 70 rule calls return no skill and a forced call
  saves about 140 tokens (649 -> 91 bytes, normally once per session); 19 of 51 field results are dropped, including one
  relevant match that scored 0.587. Lowering the default to 0.60 is an open tuning decision.
- Pipeline step catalogs: the skill catalog and mention lists are filtered by the effective session permission (agent rules
  merged with the session ruleset), the same rule a skill call is checked against. A pipeline step child session whose
  session rules re-allow a namespace therefore lists and can load those skills (`harness:*` in harness steps; the same
  applies to `research:*` in deep-research, fact-check and research-experiment, not separately measured). Only sessions
  with an explicit skill rule or wildcard permission differ. Measured: `harness:tdd` appeared in the catalog in 32 of 32
  step sessions; step catalog 25,823 -> 31,421 bytes (+5,598 bytes, about 1.4k tokens, once per step session, 10-12
  sessions per harness run; the first user turn is cached for later steps). `skill_search` still filters by agent rules
  and excludes `harness:*` skills.
- Harness and research skills are listed only to their own agents, except where a pipeline step session re-allows the
  namespace as above, and the installed copies are read-only (edits are refused; startup restores any changed file).
- Env: `HORDECODE_DISABLE_BUILTIN_SKILLS`, `HORDECODE_DISABLE_EXTERNAL_SKILLS`, `HORDECODE_SKILL_SEARCH_*` (ranking weights and
  `HORDECODE_SKILL_SEARCH_MIN_SCORE`).

---

## 6. Budget, usage and notices

### 6.1 Spend limits

- What for: stop runaway cost.
- Config: `limits.max_cost_usd` (a session and all its descendants), `limits.daily_max_cost_usd` (all sessions sharing the
  database, per local calendar day), `limits.soft_ratio` (default 0.8: one short reminder plus a toast at that fraction).
  Checks run before each model call, so a turn can overrun slightly.
- At a cap an interactive session offers to raise it by $5 or stop. A background subagent or `horde run` ends the turn with a
  budget error and reports `Budget exhausted: ...` to its parent; no new subagent spawns while a cap is over. `supervisor status` and
  `wait` report `cost` and `tree_cost`.

### 6.2 Provider usage meters

- When a subscription key is connected for a provider that reports allowance windows, the sidebar shows the 5 hour, weekly and
  monthly windows and `/usage` shows the same meters with reset times. The prompt footer shows `Go limit reached` while the
  selected model's window is limited. (Public copy: "provider usage meters".)

### 6.3 Notices

- Background failures (MCP, peer, supervisor health, database upkeep, startup, scheduled tasks, checkpoint fallbacks) show one
  short note per failure streak and one recovery note, at most four lines per burst. `notices: false` hides them. Errors and
  permission prompts always stay visible. Work and logs continue either way.

### 6.4 Sidebar cost, cache and token rows

- Session cost and total tokens include subagents, the checkpoint writer and advisor reviews and drop on undo or delete. For
  Anthropic models the `Cache` row shows the hit rate and the `TTL` row `warm mm:ss` or `cold` with the re-cache estimate.
  `provider.<id>.models.<m>.cachePromptTTL: "1h"` requests one-hour entries (default `"5m"`). Prices: `provider.<id>.models.<m>.cost`
  (`input`, `output`, optional `cache_read`, `cache_write`, `context_over_200k`) in USD per million tokens.

---

## 7. Interface helpers

- Prompt suggestions: after a turn a ghost suggestion for your next message appears; Right arrow accepts.
  `experimental.predict_next_prompt` (default true). It skips child sessions, gives up after 20 s and never suggests push, publish,
  release, deploy, delete, force, `reset --hard` or send.
- Return recap: after 15 or more minutes away a recap banner (built from the checkpoint and the last reply) shows once;
  `recap.enabled: false` in the TUI config turns it off. Reopening a session shows `Unanswered question: ...` for a question left
  open.
- Advisor (`/advisor`, section 8.1), `/btw <question>` (read-only side question answered in the background while you keep
  working; the answer opens in a window and never enters the conversation),
  `/background` (home image from the global config `backgrounds/` folder, PNG or JPEG up to 32 MiB / 4096 x 4096 pixels; otherwise
  the starfield, which pauses after 60 s idle), `/themes` (Hordecode theme keys `primaryText`, `agentMax`), `/never-ask` (the
  agent picks the best option itself instead of asking questions; permission requests still need you), `/context-limit`, `/undo`,
  `/redo`, `/fork`, `/timeline`, `/compact`, `/sessions`, `/models`, `/agents`, `/mcps`, `/status`, `/usage`, `/settings`,
  `/exit`.
- `/find`: a find bar over your prompts and the agent's text in this session; Enter / Shift+Enter next / previous, Esc closes.
- `/recover`: when Hordecode stopped in the middle of a turn, the turn shows `interrupted when Hordecode stopped`; `/recover`
  asks the agent to continue and names the cut-off tool calls so it checks their effect before running them again.
- `/modalities`: mark which inputs (image, audio, video, pdf) the current model accepts; saved to
  `provider.<id>.models.<id>.modalities` in the global config.
- Incoming peer messages fold to one line `Message from @<sender>: ...`; click opens the full text.
- `session ask` and `peer_send` cards (asker side) and the asked side's question note also start folded to one line; click
  opens them. A peer turn run by another Hordecode process is mirrored to every window showing that session.
- A session open in two windows: turns you type in one window do not appear in the other until it is reopened; keep one
  window per session.
- Queued message (sent while a turn runs, marked QUEUED): click it for `Send now` (stop the turn, send it at once) or
  `Stop turn and edit`; Esc twice stops the turn and puts the queued text back in the prompt.
- `/exit` or Ctrl+C in the middle of a turn counts as your own stop, so the turn shows as aborted and `/recover` is not offered;
  only an unexpected stop (closed terminal, crash, kill) marks it `interrupted when Hordecode stopped`.
- Ctrl+C on a busy turn cancels it, keeps partial output and shows `Interrupted. Press ctrl+c again to exit`; a second press
  within 2 s exits. `/exit` during a turn shows `Stopping the current turn...` and exits within 2 s and stops tracked shell
  processes. A failed turn ends with a `Turn failed: ...` toast.
- Session location: the sidebar and session list show where a session runs; the sidebar also shows a foreign directory's branch.
- "Hordecode features" (palette, System) edits `experimental.switches`, `memory.embedding` and `memory.rerank`.

---

## 8. Guardrails and safety

### 8.1 Advisor

- What for: a second model reviews the turn when work looks risky and adds short notes (`nit`, `concern`, `blocker`).
- Config (`experimental.advisor`): `enabled` (default false), `model`, `fallback` (backup model; the session's own model always
  serves last), `sensitivity` (`low|default|high`), `min_severity` (`concern`), `triggers` (`files_touched` 8, `tool_failures` 3,
  `same_error` 2, `context_percent` 70, `no_progress` 25; 0 disables one), `rearm`, `max_notes` (4), `cooldown_steps` (3).
- Behavior: primary sessions only, cannot change files; one 60 s budget covers the model chain; permanently failing models are
  skipped for the session; the footer shows `+ advisor` or `+ advisor (backup)`; each review is an Advisor row (shown to you; the
  agent sees the notes once). `/advisor` changes settings live; the on/off switch there is not saved.

### 8.2 Loop guard and stream guards

- Loop guard: when three consecutive steps repeat similar tool actions (Jaccard similarity above 0.7 over tool name plus
  normalized input), the agent gets one reminder to change approach; the turn continues. It warns again only after the streak
  breaks and re-forms. The permission `doom_loop` ask is separate.
- Stream guards (automatic): a step that ends as a fragment, repetition, empty or thinking-only output is recovered; repeating
  text triggers a mild then a strong recovery prompt; an answer cut by the output limit continues automatically up to a limit;
  malformed structured output is repaired; DSML tool-call text is salvaged. Env knobs: `HORDECODE_TEXT_NGRAM_N`,
  `HORDECODE_TEXT_REPEAT_THRESHOLD`, `HORDECODE_TEXT_TOOL_CALL_RETRY_LIMIT`, `HORDECODE_OUTPUT_LENGTH_CONTINUATION_LIMIT`,
  `HORDECODE_INVALID_OUTPUT_CONTINUATION_LIMIT`, `HORDECODE_DSML_SALVAGE`.

### 8.3 Try-best (opt-in)

- Set `HORDECODE_ENABLE_TRY_BEST_HANDOFF` to pause a turn that is stuck: a near-identical edit repeated, the same failing command
  retried, or a streak of same-kind edit/verify actions without progress. A synthetic message
  `Try-best loop detected; this turn was paused.` follows. `experimental.try_best` only tunes thresholds: `edit_window` 12,
  `edit_similarity` 0.8, `edit_matches` 2, `action_streak` 4, `bash_retries` 3.

### 8.4 Write gates

- `edit`, `notebook_edit` and `write` over an existing file require that the file was read or written earlier by this session
  (the guard recognizes the same file under a symlink, `..` or `~` spelling and `hashline_read`): "`<path>` has not been
  read in this conversation. Call the read tool on this file first, then retry." A completed `write`, `edit`, `multiedit`,
  `hashline_edit` or `notebook_edit` counts as knowing the file, including after a restart through the session's persisted
  tool parts; an own write vouches only while the file's modification time is not newer than the call. A file changed on
  disk since the last read or write is refused with "changed on disk since it was last read or written in this session.
  Call the read tool on this file again, then retry." A write to an existing memory file needs a current read.
- Credential files in the data directory (`auth.json`, `mcp-auth.json`) are denied last in every ruleset. Installed Harness and
  Research skills are read-only (`installed_skill_write`). A path outside the project needs the `external_directory`
  permission (asks by default). `memory_forget` always asks.

### 8.5 Permissions, trust and approvals

- Guardrail profile (palette, Agent): `careful` asks before edits, shell commands and web fetches even when rules allow them (a
  pattern already approved is not asked again; deny rules still win; remembered per project; subagents inherit it), `normal`,
  `auto`. Auto-approve ends when the program closes and is never restored; careful is remembered per project and restored with a short notice; `--auto` starts a run in auto-approve; deny
  rules and confirmations that always need a person still apply.
- An unanswered permission prompt times out after 5 minutes; the tool call is not run and the model is told
  `Permission request timed out after 300s, command not run.`
- Project trust: before any project code runs Hordecode decides once per project whether to trust it. An untrusted project opens
  with built-in and user configuration only. The TUI asks; `--trust` on `horde`, `run`, `serve` or `attach` records the trust.
  `memory.embedding` and `memory.rerank` in a project config outside every trusted root are dropped with the warning
  "<path> is outside every trusted root; ignoring memory.embedding, memory.rerank (would download a model). Set it in your
  user config, or run with --trust in that project." The rule applies in both config loaders; a `false` value from that
  project still applies, and your own user config value survives. User config, environment content, managed policy and
  trusted projects may set the keys.
- Sessions are isolated per exact directory (session list, `--continue`, routes). `/sync/replay` and `/sync/steal` need
  `HORDECODE_SERVER_PASSWORD`.

### 8.6 Audit log, sandbox, hashline (opt-in)

- `experimental.switches.permission_audit` (or `HORDECODE_PERMISSION_AUDIT=1`): every permission decision is one JSON line in
  `<data>/log/permission.jsonl`, hash-chained, rotated at 5 MiB; `horde debug audit-verify [file]` finds an edited or removed
  middle line.
- `sandbox` switch (`HORDECODE_SANDBOX`, Linux): shell sandbox; `required` only through the environment.
- `hashline` switch (`HORDECODE_HASHLINE=1`): tools `hashline_read` (header `[path#tag]`, numbered rows, 40 KB per view) and
  `hashline_edit` (`replace`, `delete`, `insert_before`, `insert_after` against the tag; a changed file rejects the edit).

---

## 9. Reliability

- Retry: `Retry-After` up to 60 s waits inline; longer interactive waits show a countdown (5 minute wall per turn); subagent
  calls fail fast; transient errors retry up to 8 times (the waits add up to about 150 s); quota and plan-limit answers stop at once.
- Mid-stream recovery: a provider connection that drops mid-answer keeps the partial output and continues (up to 3 times per turn).
- MCP: each server's `timeout` is a number (idle) or `{startup, catalog, idle, execution}` (defaults 30000, 30000, 60000,
  3600000 ms); an expired limit names the tool and the setting `mcp.<server>.timeout.<limit>`. A server whose
  connection ends is reconnected in the background (after 1, 2, 4, 8 and 16 s, then it is `failed`; a remote
  server is tried again about once a minute while in use) or at once when a call needs it; its tools stay listed meanwhile, and a call cut off by the drop is not repeated.
  The model finds MCP tools with
  `mcp_tool_search`; `HORDECODE_MCP_TOOL_SEARCH` = `true` (default always) | `auto` | `auto:N` | `false`. Home-level and project
  `mcpServers` are imported (native servers win).
- Web search: the `websearch` tool takes `query`, `numResults` (8), `type` (`auto|fast|deep`), `livecrawl`,
  `contextMaxCharacters`. A provider that answers 429 or 5xx cools for 60 s and the other one serves; if
  none is available the answer says so and when to try again. Enable with `HORDECODE_ENABLE_EXA` or `HORDECODE_ENABLE_PARALLEL`; it is on by
  default for the `opencode` and `opencode-go` providers.
- Shutdown: `horde serve` and `horde run` handle Ctrl+C and SIGTERM: stop tool children, settle their own runs (running tool
  parts become error `Tool execution aborted`, run state rows idle, pending or running supervisor rows idle with last
  outcome `cancelled`, open stuck events resolved), exit 130 or 143 within a deadline (serve 10 s, run 5 s); a second signal exits at once.
  Run-state rows left by a dead process are swept at the next boot (section 3.2).
- Piped stdin: `horde run` reads piped stdin to end-of-file. When a message argument is present and no stdin byte arrives
  within 3 s (`PIPED_STDIN_IDLE_MS`), it prints one stderr notice "Waiting for input on stdin; pass </dev/null if there is
  none." and keeps waiting; the input of a slow producer is never dropped. A run with no message and no command shows the
  usual "You must provide a message or a command" error.
- Provider messages: a missing credential shows `Model <provider>/<model> needs credentials. Run /connect <provider>.`; a provider
  hidden by `enabled_providers` or `disabled_providers` names the filter and its config source. Sign-in requests time out after
  30 s; credentials are written atomically with owner-only permissions.
- Efficiency options: `tool.read.reuse` (true) reuses an unchanged earlier read; cache markers go on the last tool definition,
  last system message and last two messages; `HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY=1` cleans large shell output before it
  enters context (`HORDECODE_BASH_RAW=1` bypasses it while set); `tool.invocation_style: "shell"` (per tool:
  `tool.invocation_style_by_tool`) lets `task` and `session` take a shell-style `script`.

---

## 10. Storage and operations

- Database upkeep: when every session has been idle for `db.idle_minutes` (10), upkeep deletes superseded event snapshots in
  bounded batches. Keys: `db.upkeep` (true), `idle_minutes`, `batch_size` (5000), `cycle_budget_ms` (60000), `min_size_mb` (128),
  `vacuum` (`manual`; `auto` is accepted and behaves like `manual`: a full VACUUM runs only through `horde db vacuum`; idle
  upkeep reclaims free pages in bounded incremental steps). `HORDECODE_DB_UPKEEP=0` turns upkeep off.
- Retention and archive: `db.event_retention_days` (default 30, 0 keeps all) archives events of closed local sessions into
  `<database>-archive.db` before removing them; `db.archive_retention_days` (default 0, opt-in) trims the archive. Replay and
  workspace warp read archived events back.
- Commands: `horde db status [--json] [--dbstat] [--estimate]` (sizes, free pages, events, last upkeep and VACUUM, an `archive`
  line; never prints prompts or paths), `horde db path`, `horde db vacuum` (needs free space of twice the file; stops while a turn
  runs; `--force`), `horde db [query]`.
- Importing sessions from other tools: `horde session import-claude` (Claude Code, `~/.claude/projects`), `import-codex`
  (`~/.codex/sessions`), `import-opencode`, or `horde session import [--source cc|codex|opencode]` for all. Imported sessions
  appear in the session list of their project directory; a second run re-syncs only changed files (`--force` re-syncs all).
  Files are read line by line (measured: 2.7 GB of Claude Code history, 7 sessions, peak memory 2.75 GB, 19 s).
- Concurrency: two Hordecode processes on one database finish their turns; a write holding the lock longer than 2 s logs one
  warning naming its call site; lock conflicts retry over a bounded 120 s budget.
- Workspaces: `HORDECODE_EXPERIMENTAL_WORKSPACES` enables workspaces and Warp (moves a session into a git worktree; subagent
  sessions move with it, forks carry their work, reverting a turn reverts their file changes).
- OpenTelemetry: set `OTEL_EXPORTER_OTLP_ENDPOINT` (or per-signal endpoints, `OTEL_EXPORTER_OTLP_HEADERS`) to export traces, logs
  and metrics; `OTEL_SDK_DISABLED=true` stops it. Prompt text, file paths, tool arguments and error messages are never added.
  `experimental.openTelemetry` / `openTelemetryContent` control the AI SDK spans.

---

## 11. Configuration and environment

- Files: `hordecode.json`/`hordecode.jsonc`, `.hordecode/` (skills, agents, commands, workflows) first; `opencode.json` and
  `.opencode/` are read as a fallback. Unknown keys are logged with a did-you-mean hint and shown once as a TUI warning;
  `horde debug config` lists them.
- Switches (`experimental.switches`, global config, read at startup): `workspaces` (off), `orchestrator` (off), `workflow_tool`
  (on), `cron` (on), `permission_audit` (off), `sandbox` (off), `hashline` (off); each has an environment variable that wins.
  `HORDECODE_EXPERIMENTAL=true` turns on workspaces and orchestrator.
- Other config keys: `experimental.uncommitted_hint.enabled` (false: a commit reminder at the end of a dirty explicit user turn),
  `default_agent`, `model_groups`, `username`, `share`, `autoupdate`, `snapshot`, `tool_output.max_lines|max_bytes`
  (2000 / 51200). Memory model keys `memory.embedding` and `memory.rerank` are accepted only from user config, managed
  policy, environment content or a trusted project (section 8.5).
- Environment prefix: `HORDECODE_` first, `OPENCODE_` as a fallback; `HORDECODE_HOME` must be an absolute path.
- Common environment variables: `HORDECODE_CONFIG`, `HORDECODE_CONFIG_DIR`, `HORDECODE_CONFIG_CONTENT`, `HORDECODE_HOME`,
  `HORDECODE_DB`, `HORDECODE_PERMISSION`, `HORDECODE_DANGEROUSLY_SKIP_PERMISSIONS`, `HORDECODE_DISABLE_PROVIDER_ENV`,
  `HORDECODE_DISABLE_GIT`, `HORDECODE_DISABLE_AUTOUPDATE`, `HORDECODE_DISABLE_AUTOCOMPACT`, `HORDECODE_DISABLE_PRUNE`,
  `HORDECODE_DISABLE_PROJECT_CONFIG`, `HORDECODE_SERVER_USERNAME`, `HORDECODE_SERVER_PASSWORD`, `HORDECODE_PURE`.

---

## 12. Tools and CLI at a glance

- Own tools: `memory`, `memory_add`, `memory_update`, `memory_forget`, `memory_dump`, `memory_gc`, `memory_session`,
  `memory_status`, `history`, `supervisor`, `session`, `task`, `todowrite`, `workflow`, `cron`, `peer_send`, `peer_receipt`,
  `skill`, `skill_search`, `change_directory` (like `cd`; `~` returns to the project root; subagents inherit it), `plan_enter`,
  `plan_exit`, `view_image` (JPEG, PNG, GIF, WebP; `detail` high|original), `mcp_tool_search`, `hashline_read`,
  `hashline_edit` (opt-in), `websearch`.
- Slash commands from the product: `/dream`, `/distill`, `/goal`, `/contract`, `/rebuild`, `/loops`, `/deep-research`,
  `/advisor`, `/usage`, `/peers`, `/workflows`, `/workspaces`, `/worktree`, `/background`, `/context-limit`, `/never-ask`,
  `/approvals`, `/reload`,
  `/btw`, plus the standard session commands.
- CLI: `horde` (TUI), `run`, `serve`, `web`, `attach`, `session` (list, delete, import-claude, import-codex,
  import-opencode), `memory migrate-project`, `peer`, `mcp`, `models`, `providers`, `stats`, `db`, `export`/`import`,
  `upgrade`, `uninstall`, `acp`, `pr`, `github`, `debug` (config, audit-verify, embedding-check, and more).

DONE
