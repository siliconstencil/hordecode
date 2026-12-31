# Hordecode feature reference

Written from the 0.1.9 source tree (tool definitions and descriptions, config schema, command registry, flags). Config files are
`hordecode.json` or `hordecode.jsonc` (project or global config directory; `.hordecode/` first, `opencode.json` also
works). Hordecode reads configuration when a project starts: restart or reopen the project after an edit. Environment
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
- Loaded at session start (on by default): the first turn of a root session carries the project memory: MEMORY.md, then
  `rule/` and `decision/` records, then the rest, up to 6000 characters. When they do not all fit, the lines that read as
  constraints (never, always, must, do not, ...) from every record go in first. The same block is attached again after a
  checkpoint rebuild or compaction. Subagents do not get it. It costs about USD 0.0002 on a session that does not need it;
  in a test a file that a memory rule froze was edited in 0 of 18 runs with it and 17 of 18 without.
  - `memory.start: false` turns it off; `memory.reinject: false` keeps only the first-turn block; `memory.rank`
    (`lines` default, `query`, `off` = newest first) picks what stays past the limit.
  - With `memory.disable_write: true` it is off unless `memory.start` is set to `true`.
- Opt-in, all default false:
  - `memory.pin`: after a rebuild or compaction, the rule sentences you typed are re-attached word for word, with the
    MEMORY.md Rules and Decisions (about 500 tokens).
  - `memory.remind_once`: one recall reminder per context window.
  - `memory.subagent_pack`: each delegated subagent gets a small project pack on its first turn (MEMORY.md Rules and
    Decisions plus the records most relevant to its brief, about 300 tokens) and uses those records as given; it
    searches `memory` (read-only) only for what the pack does not hold. Environment: `HORDECODE_SUBAGENT_MEMORY_PACK=0|1`.
  - `memory.traces`: failed commands and tool calls are recorded as `trace/` files in project memory. Nothing is added to
    the context.
- Environment overrides (a set variable wins over config, `0` turns off): `HORDECODE_EXPERIMENTAL_MEMORY_START`,
  `..._REINJECT`, `..._RANK` (`lines|query|off`), `..._PIN`, `..._REMIND` (`window`, or `1` for every request),
  `..._OBSERVE` (record traces). Experimental, environment only, off: `..._TRACES` (records and shows the top five
  traces in the start block), `..._GATE` (asks once more when a stated rule was not recorded).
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
  context fill crosses thresholds, and on idle when at least 2 tool calls happened since the last checkpoint (30 s debounce; the idle writer starts 5 s after the session goes idle, so a Ctrl+C then exit starts none). A writer that reviews a
  delta and keeps `checkpoint.md` unchanged marks it reviewed, so the same delta does not start another idle writer. Large deltas are
  written in sequential calls; the watermark advances only after each write. After a compaction the next writer starts
  from the compaction summary. Normal writer work is only logged; a note appears when work could not be saved or
  `checkpoint.model` is wrong. Writer sessions are hidden from session lists;
  automatic dream and distill sessions are listed under `System` in `/sessions`. Their cost counts toward the session.
- Config: `checkpoint.model` (`provider/model`; default the session's model; a rejected model falls back once to the session
  model), `checkpoint.thresholds` (percent or tokens, for example `["40%","100K"]`; defaults depend on the usable window: 20/40/60/80%
  up to 200K, 10% steps to 90% up to 500K, 5% steps above; none below 25K), `checkpoint.reserved` (13000),
  `checkpoint.fork` (false; true forks the parent's prefix for cache reuse on providers with cache breakpoints),
  `checkpoint.push_caps.*` (token caps for each rebuild section, for example `checkpoint` 11000, `memory` 10000, `global` 6000,
  `notes` 6000, `recent_user` 16000), `checkpoint.task_archive_days` (7).
- Writer tool set: `read`, `write`, `edit` (`apply_patch` on models that patch), `glob`, `grep`, `task` only.
- A one-shot `horde run` waits for an in-flight writer (up to its 10 minute limit) before exiting.

### 2.2 Rebuild

- What for: after a context overflow, continue from the checkpoint instead of forgetting or restarting.
- Use: automatic on provider-signalled overflow; `/rebuild` does it now (frees context, keeps recent messages). After an
  overflow a stale checkpoint is refreshed and a writer starts before the rebuild; the wait ends as soon as a finished writer
  slice leaves a checkpoint that fits (at most 180 s automatic, 300 s for `/rebuild`). If a rebuild cannot cover the overflow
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
  `"50%"` or a per-model map; it can only lower the trigger; `0` keeps the full window, which is what `/context-limit` Default writes), `compaction.timeoutMs` (600000; on expiry the boundary is rolled
  back with a notice).
- Summary: the summary keeps decisions, rejected options, constraints and tool errors; when the session has a checkpoint it
  is given to the summary as prior state, and the summary ends with the last 5 files read or edited (re-read before editing).
- Failure: a model whose window cannot hold the system prompt and tools stops the turn with a clear error after repeated
  overflow instead of retrying forever. `/context-limit` (palette: Set context limit) sets a lower working limit.
  When a lower limit is set, the footer and the sidebar show `limit <value>` next to the model window (the percent stays
  over the model window). `/context-limit` Custom accepts `300K`, `300000` or a percent of the selected model's window; a
  value whose usable window (value minus the output and compaction reserves) cannot hold the session start load warns and
  is saved only when entered a second time. A value core would ignore (at or below the output and compaction reserves, or
  at or above the model window) is refused with the reason, for Custom and the preset tiers alike. A compaction from the
  configured threshold tells the model so, also when it compacts before a step overflows and when an overflow replays an
  earlier follow-up; only a provider overflow error is described as the provider's size limit.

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
- Own children only: `cancel`, `merge`, `setmode`, `approve` and `grant-approval` work on sessions this session started,
  directly or through its children; any other session is refused. Deletes, host-state commands and `memory_forget` stay open
  for the user: `approve` and `grant-approval` do not answer them, and a background subagent that needs one is refused.
- Answering or pre-approving for a child asks the user first (permission `session_approval`): `approve` shows the child's
  title and its pending permission with its patterns, `grant-approval` shows the child or "any child". A child with no
  pending request raises no question. A rejection leaves the child's own question open for the user. `"*": "allow"`,
  auto-approve and `run --auto` do not answer it; only a rule naming `session_approval` does ("Always" is not offered).
- Contact with another conversation (`session ask` or `send` outside the own tree, `peer_send`) asks the user first
  (permission `session_contact`) and shows the target and the text. "Always" covers this pair of session trees until
  restart; `"*": "allow"`, auto-approve and `run --auto` do not answer it.

### 3.4 Fleet dashboard

- `session dashboard` prints one row per child: session, liveness (progressing, stalled after 5 minutes without activity, idle,
  failed, cancelled), age, turns, mode, worktree (`branch (+ahead) @ dir` or `shared`), title, plus a summary line
  `Fleet: N total ...`.
- TUI sidebar Subagents panel: live status per subagent, nested subagents indented under their parent. Finished rows stay
  for the whole session (the 3 newest finished per level, then `N more done`); clicking a row opens its session.
- Session list (`/sessions`): subagent sessions sit under their parent session (any depth, newest first; 3 per parent, then
  `N more`, Enter expands). Gutter markers: spinner while working, a check mark when done, a cross when failed, a slashed
  circle when cancelled. Roots and subagent sessions load with separate limits, so a day with many subagents does not push
  earlier conversations out of the list. Automatic dream and distill sessions are listed last under `System` and open
  read-only: the transcript is shown with a one-line note in place of the prompt box. On System rows pin and rename are refused (delete stays, with its confirmation) with a
  notice.
  A manual `/dream` or `/distill` runs in its own session (`Manual dream pass` / `Manual distill pass`, listed under
  System; pin and rename are refused); the session it was typed in shows busy while the pass runs, then gets a note naming the pass session.

### 3.5 Inbox and `send`

- Messages between supervisors and sessions are durable rows. The receiver sees `<inbox from=... sent_at=...>` at the start of
  its next loop iteration (up to 100 messages per turn); rows are collected after 7 days. A cancelled child can be woken again by
  `send`. Failed or blocked children are named in the parent's notification.

### 3.6 Peer messaging

- What for: let Hordecode instances on one machine (sharing one data directory) talk to each other.
- Turn on: `peer.enabled: true` (default false); choose who may deliver with `peer.accept` (`off` default,
  `same-directory`, `allowlist`) and `peer.allowlist` (absolute directory, or an instance id for direct admission). The first
  message from an unknown instance in a listed directory is held for approval.
- Tools: `peer_list` (admitted peer instances with id, pid, directory, live or stale, and the root sessions each one last
  ran, id and title; first line names this instance and session), `peer_send` (`session` receiver id and `message` up to
  16 KiB; `to_instance` and `to_directory` are optional; optional `message_id` for idempotent retries, `reply_to`,
  `conversation_id`, `hop` 0-3, `ttl_ms` up to 24 h), `peer_receipt` (`message_id`).
  CLI: `horde peer list|send|receipt|sweep|audit`; `peer list` prints each instance's sessions indented under it and
  `peer send --session <id>` alone resolves the instance. TUI: `/peers`.
- Addressing: without `to_instance`, `peer_send` resolves the receiver from `session`: the live instance that last ran a
  turn in that session (recorded at every turn start while `peer.enabled` is true, nothing is written when it is off; live means heartbeat inside 90 s and the process exists), else the
  only other live instance in the session's directory. Otherwise it refuses and lists the admitted candidates in the
  output; pass `to_instance` or ask the user. A session opened but never run in an instance is not mapped to it; it then resolves only when it is the sole other live instance in its directory.
- Replies: the delivered `<peer_message>` carries `from_session` (the sender session, absent for a session-less CLI send)
  and a line naming the call that replies (`peer_send` with `session` = `from_session` and `reply_to` = the message id).
  Attribute values are escaped, quotes included, so a crafted id cannot forge the reply target. A reply from a
  peer-started turn still needs the user's approval like any other send from such a turn.
- Limits: 16 KiB text, 3 hops, 10 sends per minute (burst 20), 100 queued per sender, 24 h time to live. A refused send names the
  reason (`text-too-large`, `hop-exceeded`, `rate-limit`, `queue-full`). Received text is untrusted data in a fixed envelope;
  slash commands inside it do nothing and a peer-started turn runs without in-session approvals.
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

#### Messages between sessions: what you see and what they may do

- Three ways a message crosses from one session to another: `session ask` (a read-only answering fork of the target),
  `session send` into a child session (created with `session create`, possibly by another tree), and `peer_send`.
  The target of `session send` must be a child session: a root session has no inbox receiver, so the send fails with
  a message that points to `session ask` (question and answer) and `peer_send` (one-way, with `peer.enabled`), the
  lanes for reaching another root session. Sessions of one tree (parent, children, subagents) are not peers and behave as before.
- Sender transcript: a block with the target's title and id, the full text sent, the reply (or delivery receipt), state
  and, for `session ask`, cost. Expanded until clicked.
- Receiver transcript: `session send` and `peer_send` appear as "Message from session <title> (<id>)" above the turn they
  start; `session ask` appears as a note on the receiver's newest answer with the question, the tools the fork ran, the
  reply and the state. Pressing the interrupt key twice in the receiver stops an answering fork or a running peer turn.
- `peer.inbound`: `ask` (the receiver approves first; no answer within 5 minutes refuses), `auto` or `deny`. Unset:
  `auto` for a sender in the same project directory, `ask` for any other. An approval needs a Hordecode process open in
  the receiver's directory.
- A message is data, never the user's approval. A turn it starts gets no in-session "always" approvals, skip-all,
  `run --auto` or parent grants; its shell commands always ask; in non-interactive runs an ask is denied; it cannot use
  `supervisor`, `workflow`, `cron` or the session actions that start or approve work. An `ask` fork and a `session send`
  turn run in the sender's process: what needs permission there is asked of the receiver's user in an interactive
  Hordecode process open in the receiver's directory (`Allow once` or `Reject`). With no such process within a few
  seconds, the sender's own process not counting, the call is denied. A headless `horde run` never answers. A sender
  that aborts, or whose process is gone, cancels the exchange.
- A `session send` turn can be stopped from the receiver: press the interrupt key twice in the view of the session
  it runs in. A `peer_send` card shows the reply once a message that quotes its `message_id` arrives from the target.
- An untrusted project cannot loosen `peer.inbound`; a trusted project's config can set it.
- Credential, key and env files (`auth.json`, `mcp-auth.json`, `.env*` except `.env.example`, `*.pem`, `*.key`,
  `id_*`, `credentials*`, `.npmrc`, `.netrc`, `.ssh`, `.aws`, `.gnupg`) are never read or written on a peer request.
  Limit: this covers tool calls. What the receiver's history already holds can still be repeated in a reply.
- Audit: `horde peer audit [--session <id>]` prints one JSON line per message: time, lane, from, to, SHA-256 and length
  of the text, tools run, state, result, reply length. The text itself is not stored in the audit record.

### 3.7 Task board and todo

- `task` tool (shared, durable board visible to subagents; ids `T1`, subtasks `T1.1`): `create` (`summary`, optional `parent_id`),
  `list`, `get`, `start`, `block`/`unblock`/`done`/`abandon` (each needs a non-empty `event_summary`), `rename`. Use it for work
  with 3 or more steps, work that spans turns, or work another agent must see. Done and abandoned tasks leave the default list
  after `checkpoint.task_archive_days` (7); rows are kept.
- `todowrite`: the agent's own session checklist (disabled for subagents by default).
- Task gate: before the main agent stops, open or in-progress tasks produce one reminder per user turn to finish or abandon
  them; then the stop is allowed, and an unchanged board gives no further reminder.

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
  `workflow.scriptDeadlineMs`. Switch: `HORDECODE_EXPERIMENTAL_WORKFLOW_TOOL` (on). `/workflows` lists runs and keeps their
  counters fresh while any run is active (every second for 5 minutes, then at most every 10 s). Interrupting the
  turn that runs a workflow (Escape twice in the prompt) cancels the run and logs `Workflow <name> cancelled because the
  turn was aborted`; the tool result reads `Workflow <name> cancelled`. Escape in the `/workflows` list only closes the
  list; the run goes on. An `async: true` run is stopped with the `cancel` operation.
- A run whose process was killed is settled at the next start: no live process holds it, so it is marked failed with
  `interrupted: ...` (shown as `interrupted` in `/workflows`); its journal is kept and `resume` continues it.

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
  `/loops cancel <id>` cancels one.
- Rules: jobs only run while a Hordecode process for the project is running, after the first turn of that process has
  started (the turn's session is where fires land), and while that session is idle; nothing runs while
  the app is closed (for jobs that must run while Hordecode is closed, use the OS scheduler: crontab, systemd timer,
  launchd, Task Scheduler). Fires queue at "later" priority so your input is never preempted. After a restart, a durable
  recurring job that missed runs fires at most one catch-up for the most recent missed time within 7 days, with a visible
  notice, never one per missed time; a missed durable one-shot fires once (shown as its `cron fire` row). Due and
  missed fires wait for that first turn: reopening the app alone fires nothing; a catch-up runs right after the first
  turn of the reopened process. Shell commands in scheduled jobs
  need your approval. A failed run retries 3 times (60, 300, 900 s) with a notice. Retry, missed-run, disabled and
  loop-stopped notices are also kept in the transcript as a muted note (like the catch-up note), and their times print in
  local time. The sidebar Loops panel shows, per job, the next run and the last run in local time, `failed, retry <time>` while
  a retry is pending and `disabled after N failures` in red. The cron tool row, the sidebar and `/loops` show the same next
  run (the scheduler's actual fire time, jitter included) in one local format. `/loops` with nothing after it (or the palette entry
  "Scheduled jobs and loops") lists the same without a model turn; `/loops cancel <id>` and other arguments go to the agent,
  which can also change jobs. Config: `cron.timezone`;
  switch `HORDECODE_EXPERIMENTAL_CRON` (on).

### 4.5 `/goal`

- What for: let the agent keep going until a stop condition is true.
- Use: `/goal <condition>`; a judge model checks the transcript after each stop and either accepts, rejects with a reason (the
  agent continues) or declares the goal impossible. At most 12 continuations. `/goal clear` aborts.
  A turn that ends in an error, a refused permission or a spend limit is not judged. If the judge cannot answer, the turn stops, the goal is kept and is
  checked after the next message. A goal survives a restart. Each check reads the whole transcript; its cost is counted in the session cost.

### 4.6 `/contract`

- What for: an acceptance contract: the work is accepted only when criterion commands pass.
- Use: `/contract <objective> ;; <criterion command> ;; ... [;; protect: <path>] [;; unattended] [;; no-baseline] [;; cap: wall|tools|cost ...]`;
  `/contract status`; `/contract clear`. Each criterion runs once at arm time to record a test-count baseline (bun test, jest,
  vitest, pytest, cargo test, go test); a later run with fewer tests fails. Only the user-typed command arms a contract.
- State: the sidebar Contract block shows `active`, then `verified`, `failed` or `blocked` with the criteria count or reason. A
  finished contract, verified included, stays shown until `/contract clear`. A contract lives in the running process: quitting or restarting Hordecode
  clears it (armed or finished), so arm it again with `/contract` after a restart.
- Config defaults (all off unless noted): `contract.max_wall_ms`, `contract.max_tool_calls`, `contract.max_cost_usd`,
  `contract.checkpoint` (false; pins a git ref `refs/hordecode/contract/...`), `contract.baseline` (true),
  `contract.unattended` (false). A breached cap ends the contract as blocked.

---

## 5. Skills

- `skill` tool loads a skill by name; `skill_search` (query) finds skills by name, alias and BM25 relevance and auto-loads a
  high-confidence match. The agent searches only when no skill listed in its catalog covers the task or you
  ask for a skill, at most once per turn; `HORDECODE_SKILL_SEARCH_GATED=0` restores a search on every first message. 23 built-in skills ship (for example `arxiv`, `deep-research`, `skill-creator`, `pdf-official`,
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
  sessions per harness run; the first user turn is cached for later steps).
  `skill_search` searches the same set: the skills the effective
  session permission allows.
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
- At a cap an interactive session asks Stop or Raise limit by $5; Stop is preselected, so Enter alone never raises the cap. A background subagent or `horde run` ends the turn with a
  budget error and reports `Budget exhausted: ...` to its parent; no new subagent spawns while a cap is over. `supervisor status` and
  `wait` report `cost` and `tree_cost`.
- Stop records one `Budget exhausted` line per exhaustion: a later over-cap turn at the same limit (also after reopening)
  asks again and, on Stop, ends with no model call and no second line. Raising the limit starts a new exhaustion. Background
  writers (checkpoint writer, fork subagents) count toward the tree cap and stop at it without asking; no checkpoint-writer
  session is created while a cap is over (idle, threshold or manual trigger).

### 6.2 Provider usage meters

- When a subscription key is connected for a provider that reports allowance windows, the sidebar shows the 5 hour, weekly and
  monthly windows and `/usage` shows the same meters with reset times. The prompt footer shows `Go limit reached` while the
  selected model's window is limited. The sidebar meters belong to the provider account, not the session: when the session
  model runs on another provider the panel says `account; session on <provider>`. (Public copy: "provider usage meters".)

### 6.3 Notices

- Background failures (MCP, peer, supervisor health, database upkeep, startup, scheduled tasks, checkpoint fallbacks) show one
  short note per failure streak and one recovery note, at most four lines per burst. `notices: false` hides them. Errors and
  permission prompts always stay visible. Work and logs continue either way.
- Notice history: every toast the TUI showed in this run (the last 200, kept in memory only) is listed by the palette entry
  "Notices" (`/notices`), newest first with local time, level and text across the dialog width; a coalesced burst is one row
  marked `[N lines]`. Enter shows the full text. While warnings or errors
  arrived since the list was last opened, the session footer shows `N notices /notices`.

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
- Return recap: after 15 or more minutes away a recap banner (built from the checkpoint and the last reply) shows once per
  idle gap, also on a screen that was left open with no key pressed (it appears by itself when the gap is reached);
  `recap.enabled: false` in the TUI config turns it off. Permission prompts that timed out while you were away are named in
  the recap. Reopening a session shows `Unanswered question: ...` for a question left
  open.
- Advisor (`/advisor`, section 8.1), `/btw <question>` (read-only side question that never enters the conversation),
  `/background` (home image from the global config `backgrounds/` folder, PNG or JPEG up to 32 MiB / 4096 x 4096 pixels; otherwise
  the starfield, which pauses after 60 s idle), `/themes` (Hordecode theme keys `primaryText`, `agentMax`), `/never-ask` (the
  agent picks the best option itself instead of asking questions; permission requests still need you), `/context-limit`, `/undo`,
  `/redo`, `/fork`, `/timeline`, `/compact`, `/sessions`, `/models`, `/agents`, `/mcps`, `/status`, `/usage`, `/settings`,
  `/exit`.
- Ctrl+C on a busy turn cancels it, keeps partial output and shows `Interrupted. Press ctrl+c again to exit`; a second press
  within 2 s exits. `/exit` during a turn shows `Stopping the current turn...` and exits within 2 s and stops tracked shell
  processes. A failed turn ends with a `Turn failed: ...` toast.
- Ctrl+C on a permission or question prompt while the session is busy rejects the prompt and interrupts the turn through the
  same two-press exit (Escape and an idle Ctrl+C keep their reject meaning). Text typed while such a prompt is up goes into
  the prompt draft and is there when the composer returns; the prompt's letter and digit shortcuts (permission h/l,
  question h/l/j/k/1-9) keep working until an ordinary character shows you are writing. Enter that ends such typed text
  answers nothing (a question also moves back to its first answer); the next Enter answers. On a question a digit moves
  to that answer and Enter answers it, so typed text that starts with a digit never picks an answer.
- Session location: the sidebar and session list show where a session runs; the sidebar also shows a foreign directory's branch.
- Task rows: a task-board row in the transcript (create, start, done and so on) opens a detail dialog (id, summary, status,
  owner, created, last event, ended); Enter opens the owner subagent's session when there is one.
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
- `doom_loop` ask: it fires when the current step and the two steps before it each repeat the same tool call with the same
  input (a user message, a step without tools or a different call breaks the run). Identical parallel calls in one reply
  count once, and each call signature asks at most once per step. The ask follows the session's permission rules like
  every other tool ask; an unanswered ask stops the turn.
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

- `edit`, `multiedit`, `write` over any existing non-empty file, `notebook_edit`, and `apply_patch` adding over an
  existing non-empty file require that the file was read or written earlier by this session; an empty existing file can be written
  (the guard recognizes the same file under a symlink, `..` or `~` spelling and `hashline_read`): "`<path>` has not been
  read in this conversation. Call the read tool on this file first, then retry." A completed `write`, `edit`, `multiedit`,
  `hashline_edit`, `notebook_edit` or `apply_patch` call counts as knowing the file (its patched and moved paths too),
  including after a restart through the session's persisted tool parts; a failed patch does not count, and an own write
  vouches only while the file's modification time is not newer than the call. A file changed on
  disk since the last read or write is refused with "changed on disk since it was last read or written in this session.
  Call the read tool on this file again, then retry." `write` to an all-CRLF file writes CRLF when the new content has no
  CR of its own; mixed files and content with its own CR are written as given. `notebook_edit` keeps the notebook's line
  ends, indentation and final newline. `read` and `hashline_read` say so when the bytes are not valid UTF-8 (the note
  names replacement characters and the file is not changed).
- Credential files in the data directory (`auth.json`, `mcp-auth.json`) are denied last in every ruleset. Installed Harness and
  Research skills are read-only (`installed_skill_write`). A path outside the project needs the `external_directory`
  permission (asks by default). `memory_forget` always asks.

### 8.5 Permissions, trust and approvals

- Guardrail profile (palette, Agent): `careful` asks before edits, shell commands and web fetches even when rules allow them (a
  pattern already approved is not asked again; deny rules still win; remembered per project; subagents inherit it), `normal`,
  `auto`. Auto-approve ends when the program closes and is never restored; careful is remembered per project and restored with a short notice; `--auto` starts a run in auto-approve; deny
  rules and confirmations that always need a person still apply.
- An unanswered permission prompt times out after 5 minutes; the tool call is not run and the model is told
  `Permission request timed out after 300s, command not run.`, followed by advice not to retry the same call in
  that turn and to ask the user instead. The transcript gets one muted note,
  `Permission for <tool> timed out after 5 min; the command was not run.`, and the return recap names the timed-out
  prompts (`notices: false` hides the note).
- In auto-approve mode a forced ask (`memory_forget`, `bash_delete`, `bash_host_state`, local network access) waits
  only 60 seconds, since the user is likely away; set `HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS` (milliseconds) to change
  it. Unanswered, the call is auto-rejected (not a user denial): the model is told to skip it, not to retry it in the
  same turn, and to ask the user to approve it when they are back.
- In `horde run` (no `--auto`, or an ask that always needs a person) an ask is refused, and the model receives that call as
  an error naming the refused permission and telling it to continue without that action; the turn goes on with the next
  step. A repeated-call (doom loop) ask is the exception: refusing it ends the step.
- Project trust: before any project code runs Hordecode decides once per project whether to trust it. An untrusted project opens
  with built-in and user configuration only. The TUI asks when the project sets something gated (section 8.7); `horde trust` and
  `--trust` on `horde`, `run`, `serve` or `attach` record the trust.
  Of a project config outside every trusted root only an allowlist applies (section 8.7). User config, environment
  content, managed policy and trusted projects may set every key.
- Sessions are isolated per exact directory (session list, `--continue`, routes). `/sync/replay` and `/sync/steal` need
  `HORDECODE_SERVER_PASSWORD`.
- Tool boundaries: file tools (read, write, edit, patch, grep, glob) and shell resolve symlinks before the
  `external_directory` check, so a link inside the project that points outside asks for the real target. The file a
  `curl -o` or `wget -O` writes is checked the same way. Shell redirect
  targets (`> /path/file`) go through the same check (`/dev/null` and the other standard devices excepted), a statement that
  is only a redirect still asks the shell permission, and `/bin/rm`, `env rm`, `command rm` and `bash -c 'rm ...'` are also
  evaluated as `rm ...`, so a deny rule matches every spelling. The `.env` ask rule of the read tool also applies to env files
  grep finds and to env files a shell command names (`cat .env`, `< .env`); `*.env.example` stays allowed.
- Shell paths with variables: write targets and redirects written as `$HOME/x`, `${HOME}/x`, `~/x`, `$XDG_CONFIG_HOME/x` (and
  PowerShell `$env:X`, cmd `%X%`) are expanded before the `external_directory` and protected-path checks. A target that
  cannot be resolved (`$UNSET/x`, `$(cmd)/x`) asks `external_directory` with the word itself as the pattern and is never
  remembered as "always". A file argument or redirect that uses a `for` loop variable or a static assignment earlier in the
  command (`for i in 1 2; do seq 3 > part$i.txt; done`, `f=/abs/x; wc -c < "$f"`) is checked once per value. An
  unresolved relative redirect that starts with a literal name and has no `..` (`> out_$X.txt`) stays in the working
  directory and asks nothing when that directory is inside the project. A word that may name a protected credential file but cannot be resolved asks
  `protected_path_unresolved`, which a wildcard allow rule does not answer.
- Host-state commands: `bash_host_state` is a forced ask (once or reject; no "always", and neither a `*` allow rule nor
  auto-approve answers it; an explicit bash deny still wins). It covers `systemctl` enable, reenable, start, link, edit and
  set-property, `systemd-run`, `loginctl enable-linger`, `crontab` except listing, `at`/`batch` except `-l`/`-c`,
  `launchctl load|bootstrap` and `schtasks /create`, also behind wrappers such as `env`, `command`, `nohup`, `timeout`, `sudo` or `doas`, or with an absolute path. Read-only forms
  (`systemctl status`, `crontab -l`, `launchctl list`, `schtasks /query`) run as before. The prompt reads "Shell command
  changes host state outside the project".
- Absolute-path rules: a `read` or `edit` rule written as an absolute path (or with `~`) also matches the relative path a
  file tool reports, so `{ "edit": { "~/proj/secret/*": "deny" } }` applies inside the project.
- Command templates: `!`cmd`` shell blocks are taken from the command template as written; arguments are substituted
  afterwards and are never scanned for shell blocks.
- Internal git calls (status hints, checkpoints, snapshots, worktrees, trust checks) run with `core.fsmonitor=false` (and a
  null hooks path on read probes), so a repository's own config cannot start programs.
- Web fetch and local addresses: loopback (`127.0.0.0/8`, `::1`, `localhost`) and private ranges (`10/8`, `172.16/12`,
  `192.168/16`, `fc00::/7`) need their own permission, `webfetch_local`, which names the host and port (and the address a
  name resolves to). The interface asks with three choices: Allow once, Allow always (kept for that address only, in that
  project until horde exits) and Reject. A run with nobody to ask (`horde run`, also
  with `--auto`, and background subagents) does not fetch it, and auto-approve does not answer it. A wildcard rule such
  as `"*": "allow"` does not grant it. To allow without asking, set `HORDECODE_WEBFETCH_ALLOW_LOCAL=1`, or name the
  permission: `{ "permission": { "webfetch_local": "allow" } }` or
  `{ "permission": { "webfetch_local": { "localhost:*": "allow" } } }`. An untrusted project's config cannot allow it.
  Link-local, CGN and cloud metadata addresses (including `fd00:ec2::254`) are always blocked. Every redirect hop is
  checked, and asked about, before it is requested (at most 5 hops), every address a name resolves to is checked, and the
  5 MB cap is enforced while the body streams.
- Web fetch permission is a tool permission, not a network guard: `"webfetch": "deny"` removes the `webfetch` tool (and
  the system prompt then no longer suggests it), but a shell command such as `curl` can still reach the network under
  the `bash` permission. To keep an agent off the network, also restrict `bash` (for example deny `curl *` and `wget *`)
  or run Hordecode in a sandbox without network access.
- Local HTTP server: every TCP listener (`serve`, `web`, `--port`/`--hostname`/`--mdns`, `acp`, the VS Code extension)
  requires Basic auth. With no `HORDECODE_SERVER_PASSWORD` (or `OPENCODE_SERVER_PASSWORD`) a random 32-byte password is
  generated per start; `serve` and `web` print it ("server username hordecode password ..."), `web` opens the browser
  signed in, `acp`, the TUI, plugins and the SDK's `createOpencode` pass it to their own clients. To choose your own,
  export `HORDECODE_SERVER_PASSWORD` (and optionally `HORDECODE_SERVER_USERNAME`, default `hordecode`) before starting;
  clients use the same variables or `--password`. Requests that change state must send `Content-Type: application/json`
  when they carry a body (else 415) and, from a browser, an allowed Origin (localhost, 127.0.0.1, the desktop app, the
  server's own origin or a `server.cors` entry; else 403). A server bound to loopback answers only Host names
  `localhost`, `127.0.0.1`, `[::1]`, its configured hostname or a name listed in `server.hosts` (else 403). Behind a
  reverse proxy or tunnel to a loopback bind, list the public name in your global config:
  `{ "server": { "hosts": ["horde.example.com"] } }` (exact names, port ignored, no wildcard; read by `serve` and `web`).
  The generated password is printed once at start and is not written to the log. File bytes from `/api/fs/read` are sent as an
  attachment with `nosniff` and a sandbox CSP; HTML, script and XML come back as `text/plain`.
- Push and publish: `git push`, `npm publish` (pnpm, yarn, bun), writing `gh` commands, `cargo publish`, `twine upload`,
  `gem push`, `docker push`, `horde peer send` and `horde run` into an existing session ask first (`bash_publish`), also with
  `"*": "allow"` and auto-approve. Each one is asked on its own; there is no
  "always", only a rule you write (`bash_publish`) is a standing yes. An agent answering for its child works the same. An upload through `curl`, a
  script file or an MCP server is not recognized as publishing.
- Script files after approval: when a shell permission question was really shown, the script file it names must be the same
  when the command starts (content up to 1 MB, size and time above that; a file that was missing must still be missing). If it
  changed, the command does not run and the tool error names the file. No question shown means no check. Files that a script
  loads itself are not covered.
- Consent record: every question that reached you and how it ended is kept in the database table `permission_ledger` (time,
  session, permission, masked pattern, answer, and who gave it: you, auto-approve, a run without a person, a timeout and so
  on), with withdrawn approvals and auto-approve switches. `/approvals`, "Earlier answers", lists the newest 100 of the
  folder. It keeps the newest 10,000 records. It is a record only: no decision reads it, and neither memory nor a message
  can stand for an answer.

### 8.6 Audit log, sandbox, hashline (opt-in)

- `experimental.switches.permission_audit` (or `HORDECODE_PERMISSION_AUDIT=1`): every permission decision is one JSON line in
  `<data>/log/permission.jsonl`, hash-chained, rotated at 5 MiB; `horde debug audit-verify [file]` finds an edited or removed
  middle line.
- `sandbox` switch (`HORDECODE_SANDBOX`, Linux): shell sandbox; `required` only through the environment.
- `hashline` switch (`HORDECODE_HASHLINE=1`): tools `hashline_read` (header `[path#tag]`, numbered rows, 40 KB per view) and
  `hashline_edit` (`replace`, `delete`, `insert_before`, `insert_after` against the tag; a changed file rejects the edit).

### 8.7 Provider credentials and custom endpoints

A repository cannot choose where your keys go. Two rules apply.

**Untrusted project (no trust record).** Of a project config outside every trusted root only an allowlist applies, and
one warning names what was ignored ("<path> is outside every trusted root; ignoring ... run with --trust in that
project"):

- Applied: `$schema`, `model`, `small_model`, `vision_model`, `default_agent`, `compaction`, `tool_output`, `attachment`,
  `watcher`, `layout`, `enabled_providers`, `disabled_providers`; `memory` switches set to `false`; `command`, `plugin`,
  `lsp`, `formatter` and `shell`, whose code is still refused where it would run.
- `provider.<id>`: `id`, `name`, `whitelist`, `blacklist`, `only_configured_models`, `models`, and of `options` only
  `timeout`, `headerTimeout`, `chunkTimeout`, `setCacheKey`, `includeUsage`, `requireFinishReason`, `useCompletionUrls`.
  Models lose `provider` (`api`, `npm`), `headers`, and address or key fields inside `options` and `variants`.
- `agent.<name>` and `mode.<name>`: `name`, `description`, `mode`, `model`, `variant`, `temperature`, `top_p`, `prompt`,
  `hidden`, `color`.
- Permissions (`permission`, agent `permission`, `tools: false`): only `deny` and `ask`. They can raise what you allow and
  never lower it: your `deny` and the built-in agents' denials stay. An `ask` from such a project asks every time.
- Everything else is dropped, among it `mcp` (local and remote, also the project's `.claude.json`), `instructions`,
  `share`, `skills`, `references`, `experimental`, `enterprise`, `server`, `limits`, `contract`, `harness`, `workflow`.
- `{env:...}` and `{file:...}` are replaced with nothing.
- `peer`: only `enabled: false`, `accept: "off"` and `inbound: "deny"`, the strictest settings.

The isolation worktrees the runtime itself creates (under the data directory) keep the configuration of their trusted
repository; project code in them still needs its own trust. A worktree you add elsewhere needs its own trust.

On the `/api/session` routes the same project keeps only `$schema`, `model`, `default_agent`, `compaction`,
`tool_output`, `attachments`, `watcher`, harmless `providers` fields and denying permission rules.

**Trusting a project.** Opening the terminal UI in a project that is not trusted asks only when its files set
something trust would grant (any dropped key above, a substitution, `plugin`, `lsp`, `formatter`, `shell`, a command
with a shell snippet, a server in `.claude.json`, or files under `.hordecode/` or `.opencode/` `plugin`, `tool`,
`command`, `agent`, `mode`, `workflow`). The prompt lists those names; the default, and Esc, is "Keep restricted".
Outside the UI: `horde trust [directory]`, `horde untrust [directory]`, `horde trust list`, or `--trust` on a run.

The record remembers what you saw. A gated key or file that appears or changes afterwards makes the project restricted
again until you accept it (at the next start, or with `horde trust`); removing one does not. Only the project root is
compared, and file contents under the code directories are not: a changed plugin is not asked about again. A project
binary (`./script`, `node_modules/.bin`) also needs trust, so in an unprompted project use `horde trust` for those.

A provider request that a server redirects to another origin is refused before anything is sent there (neither the key
nor the prompt): the error names both origins (`provider request refused: <from> answered 307 with a redirect to another
origin <to>`). Set the provider `baseURL` to the final endpoint if that origin is intended. Redirects within the same
origin are followed (307/308 keep the method and body).

**Key bound to an address.** Also in a trusted project: when project config picks the request address (`baseURL`, `api`,
`npm`, `resourceName`, `region`, ...), a stored login or an environment key is sent only to the provider's own address or
to one your user config names. Otherwise the request fails before anything is sent:
`Refusing to send a credential for provider "<id>" to <origin>: ...`. A key the project config itself writes literally may
go to the project's address, and a keyless `@ai-sdk/openai-compatible` server (a local model server, for example) works
from a trusted project without further setup.

To allow a custom endpoint, put it in your user config (`~/.config/hordecode/hordecode.json`):

```json
{ "provider": { "openai": { "options": { "baseURL": "https://proxy.example.com/v1" } } } }
```

Only the origin (scheme, host, port) is compared. `HORDECODE_CONFIG`, `HORDECODE_CONFIG_DIR`, environment config content,
account and managed config count as yours. An entry in your user config moves that provider in every project, not only
the one that asked. On the `/api/session` routes a foreign project address is not applied and a warning is logged
instead of an error, also for a keyless local server.

### 8.8 Endpoints that send no finish reason

A tool call runs when the reply goes on to its next part or ends with a `stop` or `tool-calls` finish reason; the last call
of a reply that is cut off does not run. An endpoint that never sends
`finish_reason` fails its tool turns with an error naming the option; set `provider.<id>.options.requireFinishReason` to
`false` for it.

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
  upkeep reclaims free pages in incremental steps of 256 pages, so a foreground write waits at most one short step).
  `HORDECODE_DB_UPKEEP=0` turns upkeep off.
- Retention and archive: `db.event_retention_days` (default 30, 0 keeps all) archives events of closed local sessions into
  `<database>-archive.db` before removing them; `db.archive_retention_days` (default 0, opt-in) trims the archive. Replay and
  workspace warp read archived events back.
- Archive tiers (hot, cold, sealed). The live database is the hot tier. Sessions with no update for `db.cold_after_days`
  (default 30, 0 off) move, during idle upkeep, to monthly cold files `<database>-cold/YYYY-MM.db`: their part rows and their
  history index rows. The session row and its messages stay hot, so session lists work unchanged. An idle pass moves only when
  a trigger holds: the live file reaches `db.hot_soft_bytes` (4 GiB), the idle sessions hold at least
  `db.cold_min_eligible_bytes` (256 MiB) or `db.cold_min_eligible_ratio` (15%) of the live file, the live history index passes
  `db.history_rows_trigger` (1,000,000 rows), or the history search p95 of the process passes `db.history_p95_ms` (150 ms).
  Each session is copied, compared column by column with the live rows, then removed from the live tables in short paced
  batches (about 40 ms each, followed by a gap at least as long, so a foreground write gets in); a kill at any point is
  resumed by the next pass or by opening the session. Cold rows superseded by a later edit are kept in `part_superseded`.
  Further keys: `db.cold_batch_rows` (1000) and `db.cold_batch_bytes` (2 MiB) size one move transaction, `db.cold_dry_run`
  (false) counts without writing, `db.cold_require_backup` (true) needs a verified backup before the first move, and
  `db.hot_hard_bytes` (8 GiB, 0 off) shows a warning note naming `horde db status` when the live file reaches it.
- Sealed months: a month that can take no more cold sessions (month end + `db.cold_after_days` + `db.seal_after_days`, 7) is
  sealed: VACUUM INTO a compact copy, integrity check, zstd level 3, sha256, a decode check, then `YYYY-MM.db.zst` with a
  `.json` record replaces the raw file. A sealed file is never written again; a session moved later goes to the next segment
  (`YYYY-MM.2.db`). Reading a sealed month decompresses it once into `<database>-cold/cache/` (checked against the record).
  The cache is derived data and is evicted on every upkeep tick: stale `.tmp` files after 1 hour, copies unused for 7 days,
  then the least recently used copies until the cache fits min(1 GB, 2% of the archive budget). A copy in use by the
  process or used in the last 10 minutes is never removed; a cache hit refreshes its last-use time, and an evicted month is
  decompressed again on the next read.
- Catalogue: every archived session has a row in `archive_catalog` (always in the live database): title, topic headings
  built by SQL from the first user prompt, the most used tools and the most touched files, project, directory, time range,
  rows, bytes, file and state. `archive_catalog_fts` indexes title, topics and directory; `<database>-cold/catalog.json`
  mirrors the catalogue so the archive stays readable without the live file.
- Recall: the `history` tool's search also lists matching archived sessions from the catalogue; with `archive: true` it also
  runs full-text search inside the matching month files (at most 10, newest first). The `memory` tool lists matching archived
  sessions under its hits. `history around`, `history get` and opening a session restore it; the restore runs in paced
  batches so the server keeps answering while a large session comes back.
- Automatic verified backups (`db.backup_auto`, default on): before the first cold move, before each month seal, and when the
  live file passes a new GiB (at most weekly). VACUUM INTO (writers keep going), `quick_check`, row counts of session, message
  and part checked against the live file before and after the copy, sha256, zstd level 3 and a decode check, in
  `<database>-backup/` with `backups.json`. `db.backup_keep` (2) verified backups are kept; the oldest is removed only after a
  newer one verified. This rotation is the only removal the archive makes. The long file work (backup, seal, decompress) runs
  in a worker thread.
- Disk: one budget for cold files, sealed months, the event archive and backups, `db.archive_budget_bytes` (default
  min(20 GiB, 10% of the disk)); an info note shows at 80%, and at 100% cold moves pause. Nothing is deleted to stay in
  budget. Below `db.min_free_bytes` (1 GiB) free disk every upkeep write pauses and a warning note names `horde db status`;
  a backup also needs 1.2 x the live file + 1 GiB free and a seal 1.3 x the month file + 1 GiB. A full VACUUM never runs
  automatically.
- Downgrade: while any session is archived, the database carries schema marker 4 (`runtime_schema_version`), which older
  binaries (0.1.7 and earlier) refuse with "upgrade-required"; `horde db restore all` brings every session back and
  clears the marker, after which an older binary opens the database again.
- Visibility: each pass that did work writes one `db_upkeep_log` row (kind, status, rows, bytes, duration, longest batch) and
  one info note (`db.cold_notice`, `notices`); errors raise one warning per streak. `horde serve` runs upkeep without a client.
- Commands: `horde db status [--json] [--dbstat] [--estimate] [--check]` (tiers, archive budget, archived sessions by state,
  last cold pass, last backup and its age, the downgrade marker, the last log rows and the next action; `--check` runs
  `quick_check`), `horde db cold [--dry] [--days N] [--budget ms] [--seal]` (one pass now, every eligible session, a backup
  first when none exists; `--seal` also seals closed months), `horde db restore <session|all>`, `horde db backup [--to file]`
  (a verified backup now; without `--to` it joins the rotation), and the base status output (sizes, free pages, events, last
  upkeep and VACUUM, an `archive` line; never prints prompts or paths), `horde db path`, `horde db vacuum` (needs free space of
  twice the file; stops while a turn runs; `--force`), `horde db [query]`.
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
  (2000 / 51200). An untrusted project may set only the keys listed in section 8.7.
- Common environment variables: `HORDECODE_CONFIG`, `HORDECODE_CONFIG_DIR`, `HORDECODE_CONFIG_CONTENT`, `HORDECODE_HOME`,
  `HORDECODE_DB`, `HORDECODE_PERMISSION`, `HORDECODE_DANGEROUSLY_SKIP_PERMISSIONS`, `HORDECODE_DISABLE_PROVIDER_ENV`,
  `HORDECODE_DISABLE_GIT`, `HORDECODE_DISABLE_AUTOUPDATE`, `HORDECODE_DISABLE_AUTOCOMPACT`, `HORDECODE_DISABLE_PRUNE`,
  `HORDECODE_DISABLE_PROJECT_CONFIG`, `HORDECODE_SERVER_USERNAME`, `HORDECODE_SERVER_PASSWORD`, `HORDECODE_PURE`.

---

## 12. Tools and CLI at a glance

- Own tools: `memory`, `memory_add`, `memory_update`, `memory_forget`, `memory_dump`, `memory_gc`, `memory_session`,
  `memory_status`, `history`, `supervisor`, `session`, `task`, `todowrite`, `workflow`, `cron`, `peer_list`, `peer_send`, `peer_receipt`,
  `skill`, `skill_search`, `change_directory` (like `cd`; `~` returns to the project root; subagents inherit it), `plan_enter`,
  `plan_exit`, `view_image` (JPEG, PNG, GIF, WebP; `detail` high|original), `mcp_tool_search`, `hashline_read`,
  `hashline_edit` (opt-in), `websearch`.
- Slash commands from the product: `/dream`, `/distill`, `/goal`, `/contract`, `/rebuild`, `/loops`, `/deep-research`,
  `/advisor`, `/usage`, `/peers`, `/workflows`, `/workspaces`, `/worktree`, `/background`, `/context-limit`, `/never-ask`,
  `/btw`, plus the standard session commands.
- CLI: `horde` (TUI), `run`, `serve`, `web`, `attach`, `session` (list, delete, import-claude, import-codex,
  import-opencode), `memory migrate-project`, `peer`, `mcp`, `models`, `providers`, `stats`, `db`, `export`/`import`,
  `upgrade`, `uninstall`, `acp`, `pr`, `github`, `debug` (config, audit-verify, embedding-check, and more).
