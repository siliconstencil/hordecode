# Changelog

All notable changes to this project will be documented in this file.

## [0.1.9] - 2026-12-31

0.1.9 follows 0.1.7; 0.1.8 was not published. This section lists changes relative to the 0.1.7 release.

Headlines: long sessions keep their working state, you decide what leaves your machine, background failures now show a short visible note, and the database moves idle history into an archive so it stays small.

### New

- Documentation: a new README in 22 languages and a full [guide](docs/GUIDE.md) with use cases, all commands and tools, settings, measurements and a table for problems.
- Long-work continuity: after a context overflow, a compaction or a hard kill and resume, a session continues from a fresh checkpoint and its recent turns instead of forgetting or restarting. A new session finds earlier facts of the project by searching memory.
- Background notices: background failures show a visible note instead of only a log line, coalesced to one hint per failure streak and one recovery note, at most four lines per burst. They cover MCP, peer, supervisor health, database upkeep, startup, scheduled tasks and a checkpoint that could not be saved. Normal checkpoint work is logged and never shown. The top-level `notices` boolean (default `true`, see `docs/CONFIGURATION.md`) hides them; errors and permission prompts stay visible.
- Prompt suggestions: after a turn, a ghost suggestion for your next message is accepted with the Right arrow (`experimental.predict_next_prompt`, default on). It skips child sessions, times out after 20 s and never suggests push, publish, release, deploy, delete, force, `reset --hard` or send (in English and Turkish). Server route: `POST /session/{sessionID}/predict`.
- Return recap and pending questions: after 15 or more minutes away, a Recap banner built from the checkpoint and the last reply is shown once (`recap.enabled: false` in `tui.json` turns it off). Reopening a session shows an `Unanswered question: ...` line for a question left open. Server route: `POST /session/{sessionID}/recap`.
- Database archive: idle sessions move out of the live database when it grows (thresholds under `db.*`) into monthly files `<database>-cold/YYYY-MM.db`, and closed months are sealed with zstd and a sha256 check. Each archived session keeps a catalogue entry, so `history` and `memory` search still find it (`history` with `archive: true` searches inside the month files), and opening it restores it in paced batches. Verified backups run automatically (2 kept in `<database>-backup/`) and write their copy in bounded steps so other writers are not held, one disk budget covers the archive, and `horde db status` shows tiers, budget, last backup and the next action. `horde serve` runs upkeep without a connected client.
  Downgrade: while sessions are archived, older releases (0.1.7 and earlier) refuse the database with "upgrade-required"; run `horde db restore all` with this version first.
- Database retention: `db.event_retention_days` (default 30, `0` keeps all) archives events of closed local sessions into `<database>-archive.db` before idle upkeep removes them; `db.archive_retention_days` (default 0, opt-in) trims the archive; `horde db status` prints an `archive` line. Replay and workspace warp read archived events back.
- Project memory at session start: a root session's first turn carries the project's memory block (`memory.start`, default on) and it is attached again after a rebuild or compaction (`memory.reinject`, default on). Opt-in aids, all default `false`: `memory.pin` (your rule sentences re-attached word for word), `memory.remind_once`, `memory.traces` and `memory.subagent_pack`. Opt-in `memory.rerank` reorders memory search hits with a local model (about 296 MB download once).
- Memory guidance in prompts: subagents search `memory` and hand durable facts to the parent in a `Durable:` line, while memory write tools stay with main sessions.
- Session-tree spend limits: `limits.max_cost_usd` caps the USD spent by a session and its descendants, and `limits.soft_ratio` (default 0.8) sets one short budget reminder. `supervisor status` and `wait` report `cost` and `tree_cost`. At a cap the question offers Stop (preselected) or a $5 raise, and no checkpoint writer starts while a cap is over.
- Provider usage meters: with an OpenCode Go key, the sidebar shows the 5 hour, weekly and monthly windows and `/usage` shows the same meters with reset times. The prompt footer shows a limit-reached label while the selected model's window is limited.
- Advisor model chain: `experimental.advisor.fallback` adds a backup model, and the session's own model runs last, so an enabled advisor tries every model of the chain. Permanently failing models are skipped for the session, one 60 s budget covers the chain, and the footer reads `+ advisor (backup)` while a backup serves.
- Background images: `/background` picks PNG or JPEG files from the global config `backgrounds/` folder; oversized or unreadable files (over 32 MiB or 4096 x 4096 pixels) fall back to the starfield with one warning.
- Project trust and cross-session messages: `horde trust [directory]`, `horde untrust [directory]` and `horde trust list` manage trusted projects, and the TUI asks only when a project sets something gated. Cross-session messages show the target, text and reply to the sender and are marked on the receiver; `peer.inbound` (`ask`, `auto` or `deny`) controls them and `horde peer audit` prints the record.
- Config: `agent.<name>.tool_allowlist` limits an agent's tools; `provider.<id>.only_configured_models: true` hides unlisted models; `tool.invocation_style` (`json` or `shell`, per tool with `tool.invocation_style_by_tool`) lets `task` and `session` take a shell-style `script`; `mcpServers` from home-level and project config files are imported (native servers win). The `workflow` tool has a `list` operation.
- Consent record: `/approvals`, "Earlier answers", lists what you were asked, what was answered and by whom (you, auto-approve, a timeout). Commands are stored with secrets masked, and a record never allows anything.
- Scrolled up in a conversation, a line above the prompt shows how many new messages arrived; `ctrl+end` or a click goes to the end, `ctrl+home` to the start, also while you type (`end` and `ctrl+alt+g` acted only when the prompt had no focus).
- A long turn no longer ends at a short rate limit because of waits hours before: the five-minute wait budget starts again after every answered step.
- Feature switches do what they say: `workflow_tool` and `cron` off also remove the tools, `/deep-research`, `/loops` and stop due jobs; `orchestrator` on makes the agent selectable; with `sandbox` on the agent is told that writes outside the project are not kept, or that no sandbox was available.
- Sending again after `/undo` of the first message no longer stops the screen with an error; Enter and the arrow keys work in the input modalities, agreement and workspace file dialogs.
- Long-context prices count for a model named in your config without a price of its own, and `cost.context_over_200k` from the config is used; before, spend above 200K tokens was shown too low. `HORDECODE_DISABLE_BUILTIN_SKILLS` leaves out the built-in skills.
- Long output through a pipe arrives whole (`horde export <id> | jq`, `horde run ... | tool`); before, it was cut after 64 KB.
- A scheduled job whose model call fails is tried again as documented; before, a one-shot job was lost. With scheduled jobs switched off the sidebar no longer shows a waiting job as armed. Two Hordecode windows open in one folder no longer drop each other's scheduled jobs when both save at the same moment.
- AI SDK 6.0.259 (was 6.0.168): hardened against prototype names in MCP data and stream part ids.
- Switching an MCP server or the Advisor on screen says that the switch lasts until Hordecode closes, and which setting keeps it.
- A misspelled or unknown setting is reported in every section of the config file, for example `compaction.prun`; before, most sections dropped it without a word.
- `tui.json` problems are shown after the start: an unknown setting by name, and a file that cannot be used with the reason. Before, both were only skipped.
- The welcome screen shows its key and input hints from 80 columns on; before, they needed a 120 column terminal.
- Rejecting a permission or dismissing a question leaves one line in the conversation that says why the turn stopped (`notices: false` turns such lines off).
- Line output such as `horde run` carries no color codes with `NO_COLOR` set or when written to a file or pipe; `FORCE_COLOR` keeps them.
- New installs fetch the plugin package at 1.19.6, the version of the plugin interface Hordecode carries (was 1.17.18).
- Warnings and errors on screen take turns and no longer cover one another.
- `/undo` says so when only the messages went back and the files did not (a folder without git); help names the real key; the API key dialog names its provider; the free-usage message names `/models` and `/connect`; stopping, restarting or masking a system service asks you like starting one.
- Consent: an agent asks you before it first contacts a conversation it did not start (`permission.session_contact`), can stop, merge or approve only for sessions it started, asks each time before a publishing command such as `git push`, `npm publish` or `docker push` (`permission.bash_publish`; a yes covers that one action, never the next; uploads through `curl`, a script file or an MCP server follow the normal rules), and deletes, host-state commands and memory removal are answered by you alone, also when a background subagent needs them.
- Consent: an agent can no longer answer a permission question of its subagent, or pre-approve future ones, without asking you (`permission.session_approval`). Such grants are listed in `/approvals` and can be withdrawn there.
- Consent: when a background subagent needs an answer only you can give (a delete, a push, a contact), the question now appears in the open window with the subagent's name. Without an open window it is refused at once, as before.
- A shell command that would signal the running Hordecode process or one of its parents (`kill`, `pkill`, `killall`, also with a pid from `pgrep`) is refused with the reason.
- A script file that changed, or first appeared, after you were asked about the shell command is not run; the error names the file.
- After a compaction the footer, the sidebar and the subagent bar no longer show the old context size; the size returns with the next answer.
- An answer that quotes a `<system-reminder>` tag shows it instead of an empty place.
- `experimental.try_best.bash_retries` has an effect; the key was accepted and ignored.
- The small permission prompt of `horde run --interactive` names the subagent that asks.
- `cd dir; command` resolves paths in `dir` when it exists, so a later `cd ../..` or `../file` no longer asks for a folder outside the project. A `cd` that may not run (`false && cd dir; ...`) still asks.
- Session location: the sidebar and session list show where a conversation runs, including a foreign directory's branch.
- Contract state: the sidebar shows an armed `/contract` as active, then verified, failed or blocked with the criteria count; a finished contract stays shown until `/contract clear` or until Hordecode exits (contracts are not kept across a restart).
- Notice history: the palette entry "Notices" (`/notices`) lists the toasts shown in this run (the last 200) with local time and level across the dialog width (a coalesced burst shows its line count), and the session footer counts warnings and errors you have not looked at yet.
- Session list and sidebar: subagent sessions are grouped under their parent with done, failed and cancelled markers; the sidebar Subagents panel keeps finished subagents for the whole session and opens one on click, with the same sibling counter and cycling as a session opened from a row; automatic dream and distill sessions are listed under `System` and open read-only.
- Task-board rows in the transcript open a detail dialog with the task's status, owner and times.
- The sidebar Loops panel shows each job's next run, last run and retry or disabled state in local time (the cron tool row shows the same next run), and `/loops` on its own lists them without a model turn. Opt-in `HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY=1` cleans large bash output before it enters the context (`# raw` in a command leaves its output alone).

### Changed

- File tools share one read-first rule: `write`, `multiedit` and `apply_patch` adding over an existing non-empty file require a current read, `apply_patch` records patched and moved paths as known, `write` keeps CRLF on an all-CRLF file, `notebook_edit` keeps line ends, indentation and the final newline, and `hashline_read` notes bytes that are not valid UTF-8.
- Checkpoint thresholds a session already crossed are remembered across processes, so each `horde run --continue` no longer starts a duplicate checkpoint writer on its first turn. A new threshold still starts one, and a compaction or rebuild counts the thresholds from the start again.
- `compaction.max_context` `0` (what `/context-limit` Default writes) keeps the full model window.
- After an overflow the session continues as soon as a finished checkpoint-writer slice fits, instead of waiting for the whole writer run (still at most 180 s).
- Compaction uses the session checkpoint as prior state, the next checkpoint starts from the compaction summary, and the summary ends with the last 5 files read or edited.
- A model whose context window is too small for the current system prompt and tools no longer loops: after repeated overflow the turn stops with a clear error instead of retrying.
- Checkpoints also run on idle when at least 2 tool calls happened since the last checkpoint (30 s debounce; in the TUI the writer starts 5 s after the session goes idle); a writer that keeps `checkpoint.md` unchanged marks the delta reviewed so it is not re-run; large deltas are split into sequential writer calls and the watermark advances only after each write. Writer requests reuse the parent's request prefix only with `checkpoint.fork: true` and the same writer and parent model, which lowers the cost of the writer. Writer sessions are hidden from session lists; automatic dream and distill sessions are listed under `System`.
- Retry waits are bounded: `Retry-After` up to 60 s waits inline, longer interactive waits show a countdown (5 minute wall per turn), only subagent calls fail fast (a headless `horde run` main session waits inline up to the remaining 5 minute wall and then stops with the reset time), transient errors retry up to 8 times and quota or plan-limit responses stop at once.
- An MCP server whose connection ends comes back on its own (up to 5 attempts, or at once when a tool call needs it). Its tools stay listed meanwhile, and a call cut off by the drop is reported and not repeated; before, the server stayed failed until it was connected by hand.
- MCP requests are bounded: per-server `timeout` takes a number or `startup`, `catalog`, `idle` and `execution` limits (defaults 30000, 30000, 60000 and 3600000 ms), and an expired limit names the tool and setting. `compaction.timeoutMs` (default 600000 ms) caps compaction and rolls back with a notice.
- A busy turn: `Ctrl+C` cancels it, keeps partial output and shows `Interrupted. Press ctrl+c again to exit`; a second press within 2 s exits. `Ctrl+C` on a permission or question prompt during a busy turn rejects the prompt and interrupts the turn. `/exit` during a turn shows `Stopping the current turn...` and exits in at most 2 s, and exit stops tracked shell process groups.
- A failed turn ends with a visible `Turn failed: ...` toast and a typed error. When only the advisor fails, a warning is shown and the turn goes on. A shell command that exits non-zero shows its exit code to the model.
- The repeated-call (`doom_loop`) ask counts steps: it asks when the same call with the same input repeats in three consecutive steps (identical parallel calls in one reply count once), follows the session's permission rules, and an unanswered ask stops the turn.
- Scheduled tasks catch up after the app was closed: a durable recurring job that missed runs fires once for the most recent missed time within 7 days, with an info note, when the first turn after reopening starts; older misses are skipped and the job is rescheduled.
- Skill search runs only when no listed skill covers the task or you ask for one, at most once per turn (`HORDECODE_SKILL_SEARCH_GATED=0` restores the previous behavior). The skill catalog moved into a user-turn entry with per-skill fingerprints: the catalog is sent once and later turns send only changed entries, so editing a skill keeps the cached prompt prefix intact.
- The Hordecode theme adds `primaryText` and `agentMax` keys, improves text contrast and gives build, plan, research and max distinct colors. The home screen keeps the starfield, which pauses after 60 s without a key press or while the window is blurred.
- Delegation is clearer: the supervisor tool lists the available subagent types, depth defaults to 3 (up to 8) and breadth to 8 subagents per session tree (up to 16), supervisor activity writes are limited to one per 30 s, and `supervisor wait` reports a child's own `failed`, `blocked` or `partial` status.
- Prompts are leaner and aligned: the checkpoint-writer prompt is 38% smaller, writers get live branch and uncommitted-file state and `apply_patch`, dream and distill read the raw trajectory database with read-only `bash`, and `write` requires a current read before replacing a memory file. Prompt history lists the current session first.
- `HORDECODE_` names are read first with `OPENCODE_` as fallback (an explicit value wins even when `0`), including in release scripts; `HORDECODE_DISABLE_PROVIDER_ENV`, `HORDECODE_DISABLE_GIT` and `HORDECODE_DANGEROUSLY_SKIP_PERMISSIONS` take effect; `workflow.maxDepth` (default 8) and `workflow.maxLifecycleAgents` (default 1000) reach the runtime; `plan_exit` is registered by default. TUI start no longer runs package manager lookups.
- Prompt cache markers go on the last tool definition, the last system message and the last two non-system messages (4 breakpoints) for providers that support them; a model without `limit.context` logs one warning with a fix hint.

### Security

- `/approvals` lists what "Allow always" allowed and withdraws one or all of it without a restart.
- Careful mode stays on for background agents after a settings change. Before, it was off for them until the next start.
- A permission question keeps your selection while the session updates behind it. Before, it could fall back to "Allow once" just before Enter.
- Updated vite 7.3.8, DOMPurify 3.5.2, pacote 21.5.3 and solid-js 1.9.21.
- `horde serve` no longer runs prompts through its second session engine. `POST /api/session/{sessionID}/prompt` started a separate tool line with its own, older permission checks; it now answers 503 unless `resume` is `false` (record only). Use `POST /session/{sessionID}/message`. Reads under `/api/session` are unchanged.
- The log no longer holds whole shell commands: credentials are masked and long commands are cut. The permission audit log masks more forms
  (`--password value`, `-u user:pass`, OpenAI, GitHub, Slack, AWS, npm and Google keys).
- Built with Bun 1.4.5 (TLS, HTTP/3, DNS, zlib and zstd fixes, SQLite 3.54.1). It is stricter with company root certificates:
  a root marked `CA:FALSE`, limited to client authentication or with a too short path length is refused
  (`INVALID_PURPOSE`, `PATH_LENGTH_EXCEEDED`).
- Security updates: zod 4.6.7, ws 8.23.4, hono 4.13.28, @hono/node-server 1.19.20, OpenTelemetry 2.8.0; the MCP SDK uses the same
  zod and hono instead of older copies of its own.
- Every local server listener requires a password (`serve`, `web`, `acp` and the editor extension) and checks the request host, origin and body type; file reads are returned as attachments. With no `HORDECODE_SERVER_PASSWORD` set, a random password is generated for each start and printed by `serve` and `web`, and bundled clients sign in automatically.
  Upgrade: set `HORDECODE_SERVER_PASSWORD` (optionally `HORDECODE_SERVER_USERNAME`, default `hordecode`) for a fixed login (`horde run` and `horde attach` take it with `--password`); a server behind a reverse proxy or tunnel lists its public names in the global `server.hosts` setting.
- Web fetch asks before reaching loopback, private-range or local host targets (`webfetch_local` permission), checks every redirect hop and stops reading a body at 5 MiB; link-local and cloud metadata addresses stay blocked.
  Upgrade: add `{ "permission": { "webfetch_local": "allow" } }` (or a host pattern such as `"localhost:*"`) to fetch local development servers without a prompt.
- Shell commands that change host state outside the project (system services, `systemd-run`, `loginctl enable-linger`, crontab edits, `at`, `launchctl load`, `schtasks /create`), also behind `sudo` or `doas`, always ask a person; read-only forms run as before.
- An untrusted project's config is limited to safe settings: its permission rules can only tighten, and it cannot add provider packages, enable memory indexing or reranking, or cause config files to be written.
- Provider requests never follow a redirect to another origin, and credentials and provider settings stay with the provider that defined them and out of child process environments.
- Permission rules cover the real target of file and shell actions: symlinks, redirects, variable and home forms of write targets, equivalent command spellings, Windows path forms, environment files, and absolute-path rules matched against relative paths.
- Turns started by another session ask a human for every permission, and orchestration tools are refused there.
- Tool calls run only after the provider confirms the reply finished; streamed events are size-capped; quoted checkpoint and compaction text is escaped; shell blocks in command templates come only from the template itself; internal git checks ignore project hooks.
- Memory searches and dumps stay within the current project plus global memory unless an explicit scope is chosen, and hidden system agents have fixed tool ceilings.

### Fixed

- Searching in the session list filters the list again; the text was shown but never reached the search.
- npm: the commands also work when the package manager runs no install script (the default of npm 12).
- `/compact` during a running turn: a queued message is answered and open work goes on afterwards.
- Never-ask: after a restart the screen shows the saved state.
- A tool call with broken arguments or an unknown tool name tells the model what was wrong with it again.
- Two running programs no longer overwrite each other's memory entries when the agent uses `multiedit` or `hashline_edit`.
- `/deep-research` no longer stops at its first step because the agent looked at the files before it wrote the brief.
- A scheduled shell command that lost its approval at a restart is reported once; it no longer starts a model turn at every fire.
- A loop set just before the full or half hour no longer fires at once.
- Project memory written before the first git commit of a folder is found again after the commit.
- Workflows such as `/deep-research` run their steps on the model of the session that started them. Before, a model chosen with `--model` was not passed on and the steps could run on another model that costs money.
- Checkpoints: when the saved checkpoint file is empty, unreadable or gone, the context is no longer cut at its position; it is written again from the whole conversation, or the conversation is summarized. A memory file that cannot be read is named to the model.
- Shell permissions: a link in the project that leads out of it is asked by its real target, and `ln` and `cd` with `CDPATH` are checked too.
- Shell permissions: after `cd -`, a bare `cd`, `pushd` or `pushd +1`, later relative paths are checked against the folder these lead to.
- A full disk is named as such, on the screen and in `horde run`, instead of a general server error or a database query.
- Settings files are replaced in one step. A full disk or a stop in the middle of a write no longer leaves
  `hordecode.json` cut off.
- `history` searches only the current folder when the folder is not a git repository. Such folders share one project
  id, so a search in one could answer with a conversation held in another. `scope="global"` still searches everything.
- A short message such as a greeting is answered at once instead of starting a search through memory, history and
  other sessions.
- When a model spends its whole output limit on thinking and writes nothing, it gets your request again instead of "continue where you stopped", so it stays on the task.
- A session whose messages cannot be loaded no longer opens as an empty conversation: the screen names the reason and goes back to the start, and the next open loads it again. When the archive file of an old session is missing or damaged, the message says which file and what to do.
- `apply_patch`: a move onto an existing file needs that file to be read first, a move onto the same file keeps it, and a patch with a misplaced or unknown line is refused with the reason instead of being applied without that line.
- When the network is gone, a turn waits for it for up to an hour (a try at most every 30 s) instead of stopping after eight tries; Esc ends the wait.
- Tools that replace a file ask for a read of its current text first, and a command stops when a file it loads before the script changed after the question.
- `curl -o` and `wget -O`/`-P` ask before they write outside the project, like `cp` and `>` do.
- `horde run` says on stderr when it waits for a rate limit or a busy provider, and for how long.
- Pipelines report what did not work: a harness fix step without a result is named in the result, a foreground workflow shows its failed steps, and deep-research says how many critical review findings are still in the report.
- deep-research no longer stops at the brief when the file was written but the step ended without a closing text.
- A shell command that sets a variable to itself (`S="$S"`) no longer asks for an external directory when the path is inside the project.
- The agent is told which configured MCP servers are not connected, and when they are back.
- The terminal UI starts faster: it no longer loads every model of every provider (9 MB) just to list provider names. `GET /provider` takes `models=false`.
- A remote MCP server that was down at the start, or longer than the reconnect attempts, is connected again when it comes back (one attempt a minute while its status or tools are asked for).
- The key hints of a permission question are whole at 80 columns.
- A mistyped command or option prints the reason and one line on help instead of the whole help text.
- A cleared tool result tells the model how much was cleared and how to get it again; prompt suggestions follow the language of your last message.
- The slash menu no longer waits for the slowest MCP server, and the prompts of a server that connects later appear as commands without a restart.
- If the server part of the terminal app ends on its own, waiting requests fail with a clear message instead of hanging.
- A session with many subagents no longer freezes the screen: the subagent list is refreshed in one step, and only when something changed.
- Starting Hordecode reads only the history that can be searched instead of parsing every stored step and reasoning part again.
- The question about a command whose file name is hidden by a variable says why it is asked and shows the command.
- An open MCP list notices a remote server that stopped answering.
- The completion message of a workflow counts the steps that failed or timed out.
- A runtime warning is no longer printed across the screen when a permission question opens.
- In a long turn (one request, many steps) each checkpoint starts right after the last saved step. A checkpoint starts only when there is something new to save.
- Typing a slash command that is not available on the current screen (for example `/undo` in an empty session) no longer runs an unrelated command on Enter.
- Esc in `/connect` goes back one step (API key to auth method to provider list) instead of closing the dialog, and a running wait shows its elapsed time.
- The checkpoint writer no longer leaves out the older part of a long stretch of work: it hands over everything from the last checkpoint on. A run started while the session was idle also knows the model's context size now, so it needs far fewer calls.
- Errors that stop the screen from drawing are written to the log file with their stack.
- A full disk no longer ends the app through its log file or through the saved output of a long command; the command says that only a part of its output was saved.
- Starting another session no longer deletes the log file of a session that still runs.
- A permission question that is taller than its window scrolls and says how many lines are hidden. The end of a long command or folder list could be cut off without a word.
- The background checkpoint no longer skips messages around a compaction: a failed compaction hides nothing from it, and messages written after the last checkpoint are read even when a compaction came in between.
- Waiting for a subagent whose session was deleted returns how the run ended, instead of no answer until the timeout.
- The scan for stuck subagents no longer reads the configuration while nothing is wrong, so the global configuration is not loaded before the app asks for it.
- Reading a file that another call of the same message is still writing says so, instead of "not found" with the same path as a suggestion.
- Scheduled jobs of a session in another folder than the one `horde serve` or `horde web` was started in fire now; they never did. A scheduled shell command runs in the folder of its session.
- `steps` and `agent.<name>.steps` stop the turn also when the model or its endpoint ignores the request for a text-only last step. It went on to 200 steps.
- The reasoning level (`--variant`) reaches subagents and workflow steps that run on the model of the session, and a scheduled prompt no longer resets it.
- A workflow with more parallel steps than `supervisor.max_subagents` (8) queues the rest. They were refused and counted as empty answers.
- Permission rules for a path, such as `"secret/**": "deny"` for `edit` or `read`, hold in a project without git too. They were compared with the path from `/` there and never matched. Moving a file with `apply_patch` also asks for its target.
- Scheduling a shell command (`cron`, `loop`) passes every check of the shell tool: each part of the command against the rules, outside folders, protected paths, and the delete, publish and host-state questions.
- The `/goal` check uses the same model connection as the conversation. It failed on configs with a `peer`, `cron` or other newer setting and with OpenCode
  Go, and a failed check ended the goal. Now the goal is kept when a check fails, and it is shown again after a restart.
- A turn that ends in an error, a refused permission or a spend limit no longer starts again because of a `/goal`.
- A goal cleared or replaced while it is being checked stays cleared or replaced. The cost of the checks is part of the session cost.
- Max mode: the judge sees the user's request, a candidate that repeats itself no longer discards the others, and a step without a judgement says so.
- `horde agent create` names its session, which OpenCode Go requires.
- A file that you or another program change while an edit waits for your permission is no longer overwritten. The edit stops, and the agent reads the file again.
- Memory, checkpoints, the task list, the supervisor registry and the inbox each run as one instance in the app. Before, two or three copies ran side by side and did not see each other's state.
- Two scheduled jobs or loops created at the same moment are both kept. Before, one could disappear without a message. The answer to a new loop now gives its id and says that it fires once.
- Several Horde versions open at the same time no longer remove the skill folders the others are using.
- After an upgrade an open session no longer gets the whole list of bundled skills again (24,000 characters each time).
- A skill file with broken frontmatter and a plugin that fails to load are named in a notice and in the output of `horde run`. They were skipped silently.
- `/settings` and `/config` open the window that the hint under the prompt calls settings.
- The delete question and shell deny rules also apply to commands inside `bash -c`, `eval`, here-documents, `echo ... | sh`, `find -exec` and to a
  command held in a variable (`X=rm; $X -rf dir`).
- Permission rules, the delete question and the env file question read a shell command the way the shell does: backslashes, quotes
  inside a word, `$'..'` and `$(echo ...)` no longer hide a command name or a path. `cat $(cmd)` and a command whose name is only
  known at run time ask first.
- A subagent's result reaches the main session once. A message sent to a running subagent added a second or third notice of the same
  answer, and a result read with `supervisor wait` arrived again as a notice.
- `notebook_edit` refuses a notebook that is not valid UTF-8, like the other write tools, and keeps a byte order mark.
- The delete question also comes for `find ... -delete`, for a destructive git command behind git options (`git -C dir reset --hard`),
  for `-f` in any option group (`git clean -xdf`) and for pushes that rewrite or delete a remote branch (`+main`,
  `--force-with-lease`, `--delete`).
- `read` accepts a negative offset: `-50` reads the last 50 lines.
- A skill written during a turn is found by the skill tools in the same turn, and `GET /skill` lists it at once.
- Installing a plugin from a private git repository works again when the host answers with a sign-in page.
- A subagent with structured output no longer fails when the endpoint refuses a forced tool choice; the step is sent again without it.
- The scripts of the bundled skills are installed executable, so the calls in the skill texts work as written.
- `/reload` reads settings again and rebuilds tools and MCP connections without closing the screen. It waits for running sessions.
- `--model` now also applies to a session opened with `--session` or `--continue`. Before, the model stored in the session won.
- A request that is cancelled while Hordecode starts up no longer breaks that part (MCP status, for example) until the next restart.
- `horde run` says so when it stays open to finish background work after the answer.
- Cancelling a workflow, or a step that times out, now stops the subagent and its running command at once. Before, they ran on to the end.
- The MCP list appears at once: a server that is still starting shows "Connecting" and no longer holds the others back. The list follows changes on its own, and a remote server that died is noticed when the list is read.
- Signing in to an MCP server while another Hordecode window is signing in says that the port is in use. It waited five minutes and then failed.
- A shell command that leaves a quiet background process behind (`cd app && server > log &`) ends after two seconds instead of holding the call until its time limit; the process runs on and the agent is told how to stop it.
- Permission check of shell commands: the target of `> file` is read from the folder the command runs in after `cd`. `cd .. && echo x > ../file` could write outside the project without a question; `cd app && echo x > ../file` asked without need. A variable set behind a leading `cd folder &&` no longer causes a question. A `cd` inside parentheses, braces, an `if` or a loop is followed too (such writes asked nothing), and a `$(seq 1 9)` loop no longer asks.
- Workflow scripts get `null` for a failed `agent()` and for a missing file, as documented. They got `undefined`, so the `=== null` checks in scripts and in the built-in pipelines missed failed steps and could count one as done. `cancel` says what it stopped, and `status`/`wait` count failed and timed-out steps.
- A second permission request or question starts fresh and never takes over the page or selection of the one before.
- Closing a fullscreen permission question frees its memory.
- Packages install correctly when the cache folder is a symlink.
- A schedule that never comes (a wrong expression, 31 February) is refused with the reason instead of being stored.
- A task that runs every few minutes and keeps failing gives a notice for the first three failures in a row, then for the 4th, 8th,
  16th and so on. Tasks that run hourly or less often still report every failure.
- Warnings of the runtime no longer print over the full screen; they go to the log.
- An internal error that nothing handles goes to the log. It no longer prints raw error text over the screen, and a `run` whose work is
  done no longer ends with exit code 1 because of it.
- `horde run` stops its shell commands when the terminal is closed; they stayed behind.
- `nohup horde serve` and `nohup horde run` go on after the terminal is closed; a dependency ended them.
- A history search in the archive names the month files it could not read, instead of answering "0 matches".
- A project rule or decision in memory that is edited during a session reaches that session, not only a new one.
- A wrong color in an agent or mode file is reported and no longer stops the start. Any other wrong field in a `mode/*.md` file is
  now an error that names the file and the field; such a file was dropped without a word.
- A broken `HORDECODE_ROUTE` starts on the home screen instead of ending the start; a broken `HORDECODE_AUTH_CONTENT` is logged.
- The question for a shell command that reads an env file names the file and shows the command.
- The key hints under the prompt no longer break letter by letter when the sidebar leaves little room.
- `deep-research` stops with an error when its gap check returns nothing, instead of recording that there are no gaps.
- A plain database write no longer fails after 100 ms when another write is already waiting for the lock; it waits up to 5 seconds as usual.
- `deep-research` says in its result when critical findings were fixed and the fixed report was not reviewed again.
- Two skills, agents, commands, hooks or custom tools with one name no longer swap between turns: files load in a fixed order.
- `/find` matches the Turkish letters `İ`, `I`, `ı` and `i` with each other.
- `/modalities` keeps text output for a model that has no output data.
- The running "Thinking" line counts the time after five seconds, so long reasoning no longer looks stuck.
- Something you set up that cannot be loaded is reported once, by name and with the reason: a skill without a valid name, two different
  skills with one name, an agent, command, hook or instruction file, a plugin, or a language server that fails to start.
- `HORDECODE_CORE_ONLY` also leaves out `CLAUDE.md` files, Claude Code skills and commands, as documented; `HORDECODE_DISABLE_CLAUDE_CODE`
  also covers its commands.
- A turn whose last eight model steps brought no new tool result stops with a visible message; before, two repeating retry
  paths could alternate without limit.
- Configuration that has no effect is reported: unknown fields of an MCP server or provider, misspelled agent fields and
  permission names, and an MCP tool rule written `server:tool` instead of `server_tool`.
- `edit: deny` also hides `notebook_edit`.
- A step that ends as "tool-calls" without any call is retried a limited number of times; before, the turn asked the model
  again without limit.
- Error messages name the `hordecode` command and config file; the ACP terminal login starts `hordecode` instead of `opencode`.
- A model of a provider hidden by `enabled_providers` or `disabled_providers` names that setting and its file instead of
  asking for credentials.
- `permission: { "write": "deny" }` (also `multiedit`, `apply_patch`, `hashline_edit`, `patch`) is enforced as an `edit` rule;
  before, only `edit` was read and the rule had no effect. An `allow` under such a name does not open other edits.
- `apply_patch` keeps the line endings of CRLF files; before, every line of a changed hunk became LF.
- `webfetch` refuses an address with a user name or password in it.
- Shell guard: the command behind `timeout -s KILL 5`, `xargs -I {}`, `setsid`, `env -C DIR` and similar wrappers is checked
  for outside files and deletes; text the parser cannot read (`{rm,-rf,src}`) is asked as a whole instead of not at all.
- A tool denied with `*` stays hidden when narrower deny rules follow.
- A queued prompt taken back with Esc, "Send now" or "Stop turn and edit" keeps its attachments and the current draft, and
  returns to the prompt when sending fails.
- A checkpoint writer that ran out of time no longer shows as a session error or makes `horde run` exit 1.
- Project rules saved while a session is open all reach it, not only the last five.
- The `OPENCODE_` names of the config variables also reach checkpoint and history.
- Shell commands that print `$?` or another special shell parameter no longer ask to confirm access to `auth.json`; the credential-file guard still asks for words it cannot resolve.
- TUI: after `/rebuild` the "checkpoint #N - context rebuilt" marker now shows at the point of the rebuild at the bottom of the transcript, not next to the first message it covers. The order the model sees is unchanged.
- A shell redirect through a loop variable or a static assignment (`for i in 1 2; do seq 3 > part$i.txt; done`, `f=/abs/path; wc -c < "$f"`) is checked through its values and no longer asks "Access external directory" for the literal `$i`/`$f`; an unresolved relative redirect target that cannot leave the working directory no longer asks either, while `..`, `/`, `~` or a leading variable still ask.
- After a compaction triggered by `compaction.max_context` (or `/context-limit`), the follow-up note says the configured context threshold was reached instead of blaming the provider's size limit, also when the threshold compacts before a step overflows and when an overflow replays an earlier follow-up.
- The prompt footer and the sidebar show the configured context limit (`limit 100.0K`) next to the model window when `compaction.max_context` lowers the compaction point.
- `/context-limit` Custom warns when the value leaves no room for the session start load (system prompt, tools, first turn) and saves it only when entered again; a percent value is taken of the selected model's window instead of a fixed 1M. A value Hordecode would ignore (at or below the output and compaction reserves, or at or above the model window) is refused with the reason instead of being saved.
- The sidebar provider usage meters say whose account they show (`account; session on <provider>`) when the session runs on another provider.
- After a hard kill, a tool call that was running is reported to the model as interrupted (`interrupted (process exited)`), with any partial output kept and the interruption appended; before, the model was told the call succeeded with empty output.
- The checkpoint rebuild marker (`checkpoint #N - context rebuilt`) shows in the TUI transcript; the rebuild boundary is a user-role message and its marker was not rendered.
- An exited peer instance is no longer listed live or sent to: `peer_list` marks it stale and `peer_send` refuses it as soon as its process is gone (before, for up to 90 s), the TUI marks its instance stopped on exit, and a message is never re-addressed back to the instance that sent it.
- Peer messaging between two instances in one directory works from the tool surface: the new `peer_list` tool shows each peer instance with its sessions, `peer_send` resolves the receiving instance from the session id, and a delivered peer message names the sender session so the receiver can reply to it.
- Ctrl+C while another process holds a database write lock exits within about 5 seconds.
- Two horde processes on one database finish their turns instead of ending with `database busy (SQLITE_BUSY)`; background bookkeeping writes wait for the active writer, and a write holding the lock longer than 2 s logs one warning naming its call site. Idle upkeep reclaims free pages in small steps so a foreground write is not held up.
- Memory file writes from several Hordecode processes are serialized, so no update is lost. Memory search starts at once on a large index.
- After a provider-signalled overflow a stale checkpoint is refreshed and a writer starts, so facts survive into later turns; a rejected writer model retries once on the session's own model.
- Exact slash commands and aliases, including `/exit`, run on Enter even when autocomplete has not caught up. Text typed while a permission or question prompt is up stays in the prompt draft. Enter that ends such typed text does not answer the prompt, and a question's digit keys move to an answer instead of picking it.
- `horde serve` and `horde run` handle SIGINT and SIGTERM: they stop tool child processes, settle their own runs and exit 130 or 143; shutdown holds a 10 s deadline and an abort closes a pending permission prompt. In `horde run`, a refused permission ask returns to the model as an error and the turn continues.
- A provider connection that drops mid-answer keeps the partial output and continues (up to 3 times per turn); event streams, sockets and CLI or TUI waits recover in bounded loops with visible feedback.
- The read-before-edit guard recognises the same file under another spelling (symlinks, `..`, `~`) and `hashline_read` reads, and a full-context subagent can edit a file its parent read before the fork.
- Subagents: `session send` to a child or a resumed subagent runs as that session's next turn and reports back; a cancelled child can be woken again; a waiting subagent's permission or question ask shows on its parent after a reload, including for ACP clients; a deeply nested subagent no longer stays pending when another session holds a database write.
- Moving or warping a session carries its subagent sessions, forking carries their work, reverting a turn reverts their file changes, forked subagents keep the parent's MCP tool set, and sidebar and footer totals include subagent cost and tokens.
- Supervisor notifications omit `Status: unknown` and name `failed` or `blocked` children with that status.
- A prompt submitted during manual or automatic compaction is still answered, summaries stay bound to their boundary message, and compaction failures restore the previous boundary with a notice.
- Provider sign-in requests use a 30 s timeout, credentials are written atomically with owner-only permissions, a missing credential shows `Model <provider>/<model> needs credentials. Run /connect <provider>.`, a rejected subscription key reports a clear error, and a provider hidden by `enabled_providers` or `disabled_providers` names the filter and its config source.
- Interrupting the turn that runs a workflow (Escape twice in the prompt) cancels the run and reports `Workflow <name> cancelled`; Escape in the `/workflows` list only closes the list. Web search surfaces the server error code and cools a provider that answers 429 or 5xx, falling back to the other one.
- Failed scheduled tasks retry with a notice of the next retry, a missed durable task fires exactly once, when the first turn after reopening starts, and a failed dream or distill shows a notice and schedules its next retry.
- The return recap also appears on a screen left open with no key pressed, once per idle gap, and names permission prompts that timed out while you were away; each timed-out prompt also leaves one note in the transcript.
- Scheduled-task retry, missed-run and disabled notices stay in the transcript and print local times.
- A finished subagent session returns to idle and stays listed instead of being archived.
- A workflow run left running by a killed process is marked interrupted at the next start and can be resumed; `/workflows` keeps refreshing long runs.
- Stuck-subagent records of subagents that are no longer running are closed at start.
- Many subagents in one day no longer push earlier conversations out of the session list.
- Typing `/command arguments` quickly while the slash list is open keeps the arguments instead of clearing the prompt.
- The `history` tool prints local times with the UTC offset instead of UTC.
- The sidebar Directory section always shows a directory; a session list reload no longer drops the open session from the TUI.
- Model prompts suggest `webfetch` only in sessions that have the tool; shell pipelines get non-interactive environment defaults; token estimates and truncation count UTF-8 bytes.
- On Windows and macOS, project trust, memory path checks and the scheduler lock compare paths case-insensitively, and the install script's `--binary` option installs `hordecode.exe` and `horde.exe` on Windows and replaces the binary atomically.

- A spend cap shows its `Budget exhausted` line once per exhaustion: a later over-cap turn at the same limit, also after reopening, stops without repeating it. The checkpoint writer and other background fork subagents stop at the cap instead of spending past it, and a reopened sidebar counts the writer's spend, so it matches the cap.
- The sidebar Subagents panel keeps the 3 newest finished subagents on every nesting level, not only the first.
- System rows in the session list (automatic dream and distill) refuse pin and rename with a notice; delete keeps its confirmation.
- A manual `/dream` or `/distill` runs in its own read-only System session, listed under System, and leaves a note in the session it was typed in, instead of turning that session into a read-only System session.
- `peer_list` with `peer.accept` unset names the setting that admits peers.

### Known limitations

- `horde web` does not carry hordecode branding yet.
- On Windows, install with npm; there is no PowerShell installer yet.
- macOS and Windows builds are checked by automated smoke runs before a release; Linux x64 is in daily use.
- Release binaries are not code-signed yet; verify downloads with SHA256SUMS.
- After `horde db restore all`, the old monthly archive files stay on disk.
- Memory search with a configurable relevance threshold moves to a later release.

## [0.1.7] - 2026-12-07

### Added

- `memory_forget` removes one memory record by id: archive by default (the markdown file moves
  under `memory/.archive/` with a JSON sidecar and the index row is deleted) or hard when named
  explicitly. Every removal needs a forced human confirmation; the current project and current
  session tree are allowed, while global and foreign rows also need `confirm_foreign`. Episodic
  and cc rows are refused in v1.
  It is index removal, not a privacy wipe: checkpoints, `MEMORY.md`, dream output and the archived
  copy are not cascaded.

- Memory search tool parts record every returned hit's id, path, scope, scope_id, type and score
  under `state.metadata.hits`. The model-facing output is unchanged; MEMTEL G2 can join this
  metadata against later reads to measure hit use deterministically.

- Skills can opt out of model use: a `disable-model-invocation: true` frontmatter flag keeps the
  skill out of the model-facing list and out of skill search, and makes the skill tool refuse it,
  while the user can still invoke it. New config `skill.list_description_max` cuts each listed
  description to at most that many characters at a word boundary, counting the ellipsis; limits
  below 4 keep the first characters without a marker. The skill tool still loads the full SKILL.md.
  Unset keeps every description untouched.

- The bash tool description and the harness block now ask for independent shell commands to be
  issued as parallel calls in one response, with dependent steps kept separate and unrelated
  commands not chained; file viewing stays on read, grep and glob.

- The checkpoint writer's model request now advertises only the tools it may run (read, write,
  edit, glob, grep, task) instead of the parent's full tool schema; a call outside that contract is
  still refused at execution. `checkpoint.fork: true` keeps the parent schema on purpose, because
  there a shared prefix is the point. The writer prompt no longer claims prompt-cache sharing.

- The read tool reuses an earlier read of an unchanged file in the same session: the same path,
  offset, limit, mtime and size return a short reference to the earlier call instead of the content
  again, and only while that earlier output is still visible (not pruned, not compacted away, not
  from another session). Permission checks, LSP warm-up and the read-before-edit ledger behave as a
  full read. Opt out with `tool.read.reuse: false`.

- The research pipeline declares its execution mode before GATHER: `manifest.yaml` carries
  `execution_mode` (`delegate` or `inline`), a one-line `execution_reason`, and `max_subagents`
  (1..5 for delegate, 0 for inline). The plan gate validates the declaration, and the plan score
  falls below 1.00 when any declaration field is missing. The prompt and research skills default
  to delegation with a 5-subagent cap; the cap and the inline zero count gather children only.
  Verify/audit children (`explore`, `research-auditor`) are exempt and reported separately, with
  the exempt set defined in `conf/mode-exempt-agents.conf`.
  `research-mode-check.sh <run-id> <root-session-id>` reconciles the declaration with the post-run
  session graph, counts gather children and excludes `checkpoint-writer` children; the research
  skill's EVAL phase prints the command and TOOLBOX.md documents it.

- `checkpoint.model` selects the checkpoint writer's model (`provider/model`). Absent means the
  parent session's selected model; a malformed or unavailable value logs a warning and falls back
  to that model. The core config schema now also declares `subagent_depth` and
  `supervisor.max_subagents`, which the workflow runtime reads through `Config.Service`.

- `/btw` side question: a `session.ask` palette command, the inline `/btw <question>` form, and
  `POST /session/{sessionID}/ask` over the existing fork query. The answer appears in a dismissible
  dialog and never enters the conversation; the side ask runs on the main session's model with
  read-only tools, keeps the main history and turn counters unchanged, and records its cost on its
  own `ask:` child session. `/btw` before the first prompt explains that a conversation is required.

- Peer channel foundation (`peer-db/1`): a `peer_instance` table with a 30 s heartbeat and a 90 s
  stale window registers every process that shares a data home; `peer` config
  (`enabled`, `accept`, `allowlist`) is declared in the schema and off by default; and
  `session_run_state` gains an `owner` column so an instance removes only its own running markers
  and sweeps owners whose heartbeat is stale.

- Peer messages: `peer_message` and `peer_audit` tables (additive migration), a `peer_send` /
  `peer_receipt` tool pair and `horde peer send|receipt|list|sweep` CLI. Sends enforce the OD7
  limits (16 KiB text, hop 3, 10/min with burst 20, 100 queued, 24 h TTL) and a partial unique
  index makes `(receiver session, sender instance, message_id)` accepted once. Drain claims
  mark-first, writes message and part with deterministic ids so a crash redelivers without
  duplicating the effect, and a boot sweep requeues stale claims and expires overdue rows.

- Peer wake and drain wiring: one process-wide `PRAGMA data_version` poll every 100 ms (250 ms
  table-signature fallback) starts a drain only when another connection committed; both runLoop
  drain sites also consume queued rows at the start of an iteration, and an idle session is woken
  through the existing prompt loop. The poller idles at 250 ms without touching the database while
  `peer.enabled` is false, so enabling peer starts receiving without a restart; the `peer_send` and
  `peer_receipt` tools are registered when the tool registry starts and appear only after a restart.

- Peer trust boundary: inbound text is HTML-escaped inside a fixed untrusted-data envelope, slash
  commands stay inert, and the transcript labels the part as a peer message. `peer.accept` now
  gates delivery (`off` refuses everything; `same-directory` admits the instance's own directory;
  `allowlist` admits listed instance ids and directories, and holds the first message from a newly
  seen instance in a listed directory for five minutes). Refusals and holds are durable states with
  audit rows and sender-visible receipts. A turn triggered by a peer message runs with no in-session
  approvals, ignores skip-all and parent inheritance, cannot write configuration or agent
  instruction files, and needs human approval to send a further peer message. New `/peers` in the
  TUI lists instances admitted by the local policy.

- Dream and distill now receive a code-generated scope block: the exact instance directory, its
  session ids, the exact checkpoint and notes paths, and the project plus global memory files.
  Non-git directories no longer share the legacy `global` project id for these jobs.
- Both prompts read Hordecode's own `anchor_trace`, `supervisor_stuck_event`, `workflow_run`,
  `todo`, `inbox` and `session_context_epoch` records inside that scope; the memory index is read
  through the `memory` tool, not raw SQL copies.
- `dream.session_interval` (default 5), `distill.session_interval` (default 10),
  `dream|distill.token_cap` (default 200000) and `dream|distill.wall_time_ms` (default 900000)
  bound automatic runs. Automatic dream/distill now trigger at the end of a root session, per
  project, instead of at the start of the next one.
- Distill installs the skills it creates under `<project>/.hordecode/skills/<name>/SKILL.md` and
  must extend an existing skill instead of replacing it.
- The live system prompt names Hordecode in every model prompt, selects the smaller model prompts (which name memory and history), and appends a 14-line when-to-use block for memory, `memory_add`, history, checkpoint/rebuild, supervisor, task/todo, workflow, cron, skill and session inbox.
- After a user turn, a session that has memory or tasks gets a synthetic recall reminder naming `memory`, `task`, `supervisor` and the session memory directory, ported from the core V2 loop.
- Outbound identity is Hordecode: model requests send `User-Agent: hordecode/<version>` with an `x-hordecode-client` header, plugin and provider user agents use the same prefix, MCP registers as `hordecode`, OAuth uses the `Hordecode` client name, ACP advertises `Hordecode`, and provider titles and the provider referrer identity say hordecode.
- The README lists the seven tools that stay off by default (`search`, `execute`, `hashline_read`, `hashline_edit`, `lsp`, `plan`, `plan_enter`) and the exact flag or switch that enables each. A TUI test fails when an i18n key can no longer be produced by a static reference or a known composer.
- The tool-to-permission mapping the product asks permission for lives in one exported place; the tool-hiding rule and the system-agent tool-use release gate read it, so edit aliases (`multiedit`, `write`, `apply_patch`, `hashline_edit`) count as in-contract for dream and distill.
- A prune pass now records what it did. The log names the level it works at, then the parts it
  found and the total, then a result line with the parts, bytes and token estimate it removed and
  the session id, and every pruned tool part keeps its original output size in
  `metadata.originalBytes`. The effect of pruning is no longer invisible in stored data.
- A checkpoint writer records how it ran on its own session row (`checkpointForkMode`, `checkpointDeltaMessages`, `checkpointDeltaBytes`, `checkpointParentMessages`) and in the spawn log, so the fork and delta-only writer populations can be separated afterwards.

- MCP tool search has a mode: `HORDECODE_MCP_TOOL_SEARCH` accepts `true`/`1` (always, the default),
  `auto`, `auto:N`, or `false`/`0`; matched schemas load on the next resolve. GPT models always use
  the Codex-style search, and an empty catalog counts as deferred.
- The history tool has a `get` operation that reads one part by id, so an older part can be read
  without loading its message.
- `session create` accepts a caller-supplied id and returns a collision error instead of creating a
  second session under an id that already exists.
- File-tool edits publish a diff that applies cleanly to the file that was edited.
- Memory recall segments CJK text, so Chinese, Japanese and Korean queries match content written
  in those scripts.

### Changed

- The general and explore subagent prompts are rewritten: general is the full-capability worker, explore is read-only search.
- The write tool text no longer claims a prior read is required; write does not enforce one. The edit tool still refuses to edit an existing file that was not read in the session.
- Session-scoped cron and loop jobs bind the process-wide scheduler only on an explicit user-turn activation. Creating or reading a root session no longer re-binds it, so a background read of another session cannot steal the active session's jobs. Loop keepalive state is keyed by (session, prompt), with legacy prompt-keyed entries claimed on first read.
- The dream and distill permission ruleset is built from one exported tool list that the G2 release gate also reads, so the gate cannot report a different contract than the agents enforce. The resulting ruleset is unchanged.
- The dream and distill agents no longer have bash: their prompts and slash-command templates use the memory tool plus read, glob and grep for the memory tree and Scope-block artifacts. An executed bash call is now out of contract in gate G2. The gate accepts repeatable `--allow-tool <name>` entries, for example DCP's `compress`; the names are reported separately and do not fail the gate, and the gate does not check that a named tool is installed.
- Database upkeep scans one idle aggregate at a time in newest-first chunks and keeps a resumable
  cursor, so no single statement blocks the event loop (worst 82 ms on the 1.2M-row store, down
  from a 48.5 s full-table window); a budget-limited cycle resumes where it stopped. Sequence
  checks now cover only the aggregates scanned in that cycle.
- `horde db status` shows the cached estimate from the last cycle; `--estimate` runs a fresh full
  count and warns that it may take a minute. `horde db vacuum` truncates the WAL after VACUUM and
  reports WAL bytes before and after.
- The supervisor prompt teaches `spawn` as the default and `run` as the rare exception, matching
  the child-session model, on root requests that carry the supervisor tool.
- The workflow tool validates its input strictly: operation-irrelevant tool keys, invalid resume
  metadata and unknown inputs are rejected before a run starts, and resume persistence is hardened
  so a resume replaces its source instead of appending to it.
- Skills are rescanned at the user-turn boundary, so a skill added or changed during a session is
  visible on the next turn without a restart.
- GPT models get the Codex-style always-on shell prompt and MCP tool search, selected from the
  model id.
- `HORDECODE_DISABLE_HARNESS_SKILLS` (default false) skips the harness skill bundle entirely, so no
  `harness:*` skill is extracted or discovered; `OPENCODE_DISABLE_HARNESS_SKILLS` is the fallback.

### Fixed

- Reconcile no longer walks the memory root's `.archive` subtree. MIGMEM project-migration
  archives use `.md` files there, so every pass logged "path outside memory layout" per file;
  `memory_forget` archives as `.md.archived`. Nested `.archive` path segments remain live because
  `memory_add` accepts free-form type paths.

- A project id migration now moves project memory with the id: `memory_fts` rows are re-keyed and
  the files under `projects/<old>/` move to `projects/<new>/`, with collision suffixes, an archive
  sidecar and a reconcile. `hordecode memory migrate-project <old> <new>` prints the plan and only
  applies with `--apply`.

- The checkpoint writer and the manual rebuild resolve project memory from the session row's
  project id and directory, so a non-git project writes `projects/dir-<hash>/MEMORY.md` instead of
  the shared `projects/global` fallback when the writer's detached fiber has no live instance
  context.

- `memory`, `memory_add` and `memory_forget` resolve the current project key from the session row
  rather than the live instance directory, so a child session or a session row from another
  directory uses the memory of its own directory.

- A turn that ends with only reasoning or no content is retried once with a corrective reminder
  instead of ending empty; a second empty step ends with a terminal error. Terminal quota responses
  (429 `insufficient_quota` or `Token Plan usage limit`) are no longer retried, so a plan limit
  stops immediately while a plain 429 rate limit and per-minute quota still retry.

- File search in a directory that is not a git repository (or in the home directory) now uses
  ripgrep instead of the fff index. fff watches its whole base path with inotify, so the first
  file search in a large non-git tree could use up the system's inotify watch limit and break other
  programs on the machine. Git projects keep the fff index.

- Session-scoped cron and loop tasks now fire only in the session that created them. A task created
  by session A is skipped by every other session in the same directory and stays dormant until A
  starts or becomes the active session again; an unmarked legacy task is left dormant rather than
  fired into another session. Durable project tasks are unchanged. Previously every horde process in
  the directory hydrated `session_scheduled_tasks.json` and fired every task, so stale loops leaked
  into unrelated sessions.
- Forced-ask permission requests now carry a `forced` flag from the server. TUI auto mode, app
  auto-accept, CLI run auto mode and ACP no longer answer them, and the TUI dialog hides
  "Allow always"; a blanket allow or dangerous flag cannot bypass `bash_delete` or
  `memory_forget`.
- Memory re-index no longer deletes a row's embedding when the model is not ready. The previous
  blob is kept, the row is flagged `embedding_stale`, the vector lane skips it, and a later pass
  re-embeds and clears the flag. Backfill drains stale rows before NULL rows, with a 1500 ms
  per-pass budget and a 64-row cap. Search logs one line per call with the mode (hybrid or bm25)
  and the vector-lane size.
- Memory search loads a single onnxruntime binding per process. The release ships one copy of the
  native binding with libonnxruntime beside it, so the embedding path no longer registers two
  byte-identical bindings over one library and a long session cannot crash on the second
  registration. Windows loads onnxruntime.dll by absolute path from the same folder before the
  binding loads; musl builds keep the keyword-only fallback.
- The core runtime honours the checkpoint writer's request tool set, so a writer driven by the core run loop advertises only read, write, edit, glob, grep and task; the writer prompt now states that contract with wording that is true in both fork modes.
- The published description of `compaction.prune` now says the effective default (true), matching what the loader applies; the v2 config loader gained the same default, so the v1 and v2 paths no longer disagree about it.
- File writes are atomic: a write goes to a temporary file in the target directory and is renamed
  into place, so a write that fails (a full disk, a quota, a revoked permission) no longer leaves
  the target truncated. A report written that way was observed as 0 bytes on 2026-11-22. The mode
  of an existing file is preserved. A symlinked target stays a symlink and the file it points at
  receives the content; a file with more than one hard link is written in place so every link keeps
  the new content. JSON writes use the same path, and a full disk (ENOSPC), a quota (EDQUOT) or a
  file-size limit (EFBIG) is named in the error, while other platform failures keep the
  platform's own text. When another process holds the target open, a platform
  that refuses the rename (EPERM, EACCES, EBUSY) falls back to the in-place write, so the file is
  still written. A fallback now logs one warning with the path and the refusal code, and a target
  created between the first stat and the rename also takes the fallback instead of failing.
- `hordecode export <partial-id>` looks the id up in SQL instead of scanning a row page, so an older in-directory session resolves even when that directory or other directories hold hundreds of newer sessions; candidate admission keeps the SX3 root-ancestor and symlinked-directory rule.
- The research bundle's `marker-snapshot.sh` counts markers in its own script directory instead of the retired `research/pipeline/scripts` path.
- `/btw` refuses an empty question and the bare `/btw` token: the server route answers 400 and neither TUI entry point sends a request.
- Removed 336 unreachable i18n keys from every locale that carried them (503 to 181 in the English table), plus the unused `BashInteractive` import and the zero-consumer legacy model helpers. The product guide's `/rebuild` card now describes the wired manual rebuild.
- `memory_add` defaults its scope to the current project (or the current session when asked) and rejects an unknown scope value, so an agent can no longer write rows to guessed scopes like `free` or `decision` or to another project.
- `memory` search with no scope now covers the current project plus global memory instead of every project on the machine; an explicit `scope: "projects"` without a `scope_id` means the current project, and another project needs its explicit `scope_id`.
- `memory_add` rejects an explicit `scope_id` that is not the current project key, accepts `sessions` only for the current session or its parent chain, and rejects `cc` because CC memory is read-only.
- Prompt identity links point at `hordecode.com/docs` and `github.com/siliconstencil/hordecode/issues`, and the smaller model prompts no longer carry this repository's typecheck and test commands or its Bun/Drizzle rules.
- Autonomous database upkeep: when no turn is running and every session has been idle for the
  configured window, a single lease holder deletes superseded snapshots from the `event` log
  (newest row per part, message, session and tool call is kept; tombstones, `session.created` and
  v2 boundaries are never touched; `event_sequence.seq` never moves). Deletes run in 5,000-row
  transactions with a 10 ms pause and a PASSIVE checkpoint between them, under a per-cycle budget.
  Configure with `db.upkeep` (default on), `db.idle_minutes`, `db.batch_size`,
  `db.cycle_budget_ms`, `db.min_size_mb` and `db.vacuum`.
- `horde db status [--json] [--dbstat]`: read-only health for the database file, pages, freelist,
  event and estimated superseded rows, the last upkeep and VACUUM results, the upkeep lease and a
  process-local busy counter. It never prints prompts, titles or project paths.
- `horde db vacuum`: explicit rewrite that reports its duration, refuses while a turn is running,
  and needs 2x the file size in free disk. `db.vacuum: "auto"` lets an idle upkeep cycle run it.
  `auto_vacuum` is never changed.
- `horde stats` scopes to the current instance directory by default and reads messages only for
  sessions admitted by the SX3 rule (own directory or a root ancestor); the new `--all-sessions`
  flag keeps the old cross-directory aggregate as the explicit admin view. `/sync/history` returns
  events only for sessions in the instance directory, with the response shape and the client's
  state/exclude semantics unchanged.
- `/sync/history` applies the session-directory scope in SQL with a recursive descent from the
  instance directory's sessions, instead of loading every event row and filtering in memory. The
  response shape and the exclude/seq semantics are unchanged.
- Dream and distill runs enforce their directory scope in the file tools: read, glob, grep, write
  and edit are limited to the run's own project memory directory, the global `MEMORY.md`, and the
  checkpoint/notes files of sessions in the scoped directory. Foreign project memory and session
  checkpoints are refused with a clear error, including through a symlinked spelling. Writes stay
  on the run's project memory; the global file is read-only.
- The `memory` tool obeys the same dream/distill scope: search and dump return only the run's
  project memory, the global `MEMORY.md` and the scoped checkpoints/notes, and a call aimed at
  another scope is refused. `memory_add`, `memory_update`, `memory_gc` and `memory_session` are
  refused for those agents outside the run's project (global memory stays read-only). Other
  agents are unchanged.

- Session delete now removes that session's `history_fts` rows (and optimizes the index after a
  large delete); memory files and `memory_fts` are knowledge and stay.
- Trust gate: a project command runs when its lexical location or its real location is inside a trusted root, so a venv symlink in a trusted project is no longer denied; an absolute project command in an untrusted root is now denied like its relative spelling. Trust warnings stay on stderr in non-TUI CLI paths, go to the log, and appear as a toast in the TUI instead of painting over the screen.
- `/rebuild` now performs a manual checkpoint rebuild: it calls the checkpoint writer with the manual wait, inserts the rebuild boundary, reports the outcome (rebuilt, writer still running, no checkpoint, memory writing off, insert refused, insufficient checkpoint) and returns to idle without a model turn. Memory docs now list the seven shipped tools and describe hybrid ranking.
- TUI surface: the overlay is labelled "Developer log" and opens with a one-line hint; heap snapshots
  write under the horde log directory and the toast names the full path and size; the duplicate
  suggested palette row, the blank debug memory line for the first three seconds and the variant
  cycle on models without variants are fixed; an interrupted shell call with no streamed command
  reads "interrupted" instead of a bare `$`; the dead `session_share` keybind no longer binds; and
  the legacy variant prompt names Hordecode. A headless palette and slash inventory test now runs against
  the live keymap registry, and the README lists the seven shipped memory tools.
- Non-git projects resolve `.hordecode` against the instance directory instead of the filesystem
  root (`worktree: "/"`), so a distill run can write its skills; a root worktree without an
  instance directory is refused instead of writing `/.hordecode`.
- Automatic dream/distill skip their own sessions, so `interval_days: 0` cannot spawn an unbounded
  chain. Token and wall caps use their documented defaults even when unset, and the wall cap now
  stops the loop instead of timing out only the waiter.
- The generated scope is windowed (7 days for dream, 30 for distill) and lists only checkpoint
  files that exist.
- `dream.auto` documentation now says the default is false, matching the code.
- The connect surface links to the Console API keys page and uses the Console name consistently.
- LLM refusal messages such as "model isn't included in your plan" or "model is not available" are classified non-retryable instead of being retried with backoff; temporarily unavailable, overloaded and 5xx responses still retry.
- Release `preflight` passes when the changelog or package version match sits near the top of a large
  file, and `npm publish` gets a configurable fetch timeout plus a longer registry poll window.
- SQLite: hot-path legacy writes (session create/delete, spawn, registry, import) wait on a process writer gate while an Effect transaction is open, so they no longer busy-wait on the JS thread behind the 5 s timeout. The legacy and Effect clients keep separate native connections, so a legacy write never joins an open Effect transaction. BUSY/LOCKED statements retry with bounded backoff (0, 250, 500, 1000, 2000 ms; never COMMIT, never a non-lock error). A lock failure now surfaces as a `DatabaseError` carrying the native reason, code, native message, operation, duration and instance instead of a bare "Failed to execute statement"; the raw lock error the legacy client throws is mapped the same way.
- Message and part `SyncEvent` writes (update and remove) now wait on the same writer gate as the other hot-path legacy writes before they run, so a turn's part update cannot busy-wait on the JS thread behind an Effect transaction that another session or upkeep holds open. The gate is only consulted when a transaction is active; an idle gate costs one synchronous check.
- Writer gate: a woken waiter re-checks whether a transaction is still open before it proceeds, so a second transaction that starts between the wake and the write keeps the legacy write gated instead of letting it run inside that transaction. The overall 10 s wait bound is unchanged.
- Config references: the agent state reloads the reference list once the `core/config-reference` plugin is ready, so an `external_directory` request inside a configured reference is allowed at startup instead of asking when the plugin load and the reference materialization raced.
- The sidebar telemetry header and timing panel show whole-session user turns and completed assistant steps from a server count instead of the loaded 100-message window; the counter text cycles turns, steps or both and remembers the choice. The counts refresh as soon as a prompt is sent and a completion that lands during a load is not lost. The tools row is titled `Tools(100)` with a `/step` suffix so its 100-step scope is visible.
- Memory could be written under the wrong key and then be unreachable. The project key now comes
  from the session's own record, so a child session or a session started from another directory
  reads and writes the memory of its own project, and the checkpoint writer no longer falls back
  to the shared global file.
- A forced confirmation dialog could open without saying what it would remove: a destructive
  shell command could show no command, and a memory removal showed only the tool name. The dialog
  now shows the full command and each delete step inside it, or the memory file, path, id, scope,
  type, size and mode.
- Several Hordecode processes in the same directory could each post a stalled-subagent notice for
  the same subagent. A stall notice is now sent only by the process that owns the subagent, and it
  wakes the waiting session the same way other subagent notices do unless the person stopped that
  session.
- Opening several Hordecode terminals at the same moment on a new machine, or right after an
  upgrade that changes the database, could make some exit at start with a database error. Startup
  now serializes the first start: one process prepares the database and the others continue once
  it is done.
- Supervisor child-session fixes: the checkpoint's Active Supervisors list finds children by their
  parent session instead of only parent-keyed rows; a cancel cancels every child-keyed descendant
  and the parent route lists them; and the TUI deduplicates supervisor rows that arrive under
  different hydration keys.
- Child sessions use the root task board: creating, listing, finding and updating a task by id acts
  on the tree board, so a child can see and update the task its parent created.
- Supervisor session trees: the HTTP task route, a nested task's auto-start and nested progress all
  resolve to the tree root's board, so a grandchild's work lands on the same board as its parent's.
- Permission answers reach the whole session tree: an "always" or "reject" reply clears the matching
  pending asks of the child sessions in that tree, and only in that tree.
- A child session starts in the directory its parent changed to with `change_directory`; without a
  change it keeps its own directory (a workflow worktree stays bound to its worktree).
- Memory search survives a first boot on a database written before the CJK index: `body_idx` is
  indexed as stored and the index is rebuilt before the backfill, so the backfill cannot corrupt
  the FTS table with a delete of tokens the index never held.
- History search indexes live part updates from EventV2 instead of only the initial write, so a
  message written during a turn is searchable without a restart.
- A cron job honors the idle state, and a loop with no keepalive ends instead of staying armed.
- A request whose system prompt alone exceeds the model's context stops before it is sent instead
  of failing at the provider.
- A degenerate retry uses the checkpoint-writer reminder, and reminders and the MCP marker are not
  attached to notices that are ignored.
- The index migration stops cleanly on a closed handle instead of erroring mid-migration.
- History FTS gains a `body_idx` search column and a resumable first-boot index migration,
  matching memory, so a store written before the column exists indexes cleanly.
- An MCP server that exits reports its stdio exit code and the tail of its stderr.
- A sync replay validates the complete history it is about to replay before it starts.
- An in-limit BMP attachment is transcoded to PNG so a model that does not accept BMP still sees it.
- Read reuse works in a live session again. The digest that proves the earlier read is still
  intact now covers the file content the model read instead of the wrapper text around it, so a
  plugin that rewrites the tool output (the harness DCP plugin appends a message-id marker) no
  longer turns a repeated read into a full read. The earlier read has to be visible to the tool,
  so it comes from an earlier step or turn; two reads issued in the same step stay independent. A
  prune soft-trim still invalidates the match, and a file that changed on disk is still read in
  full.

### Security

- `/sync/replay` and `/sync/steal` no longer pass through when the server has no password. They can
  move a session across directories, so they now require a configured credential and answer 401
  otherwise (AT-9). `/sync/start` and `/sync/history` keep the ordinary pass-through behavior.
- Sessions are isolated per exact directory: the list, `-c` and every session route (including workflow and TUI select) show and open only sessions created in the directory the instance runs in; parent, subdirectory and other directories are refused by the server, and the old "disable session directory filtering" toggle no longer widens the list.
- The CLI `export`, `import`, `session delete`, the external importer commands and every session-tool action that names a session apply the same exact-directory rule: a foreign id is not found, a `--dir` child under the caller stays reachable, and importing an id that already lives in another directory is refused instead of moving that session.
- Checkpoint writer: tools outside its read/write/edit/glob/grep/task contract are refused at execution, and a child it spawns cannot write outside the memory tree.
- Saved permissions ("Allow always") are keyed by exact directory for non-git projects; git projects keep the project-wide key. Legacy grants saved without a directory are not applied in a non-git project (the user is asked once more); the rows are left in place.
- Project memory (Tier 1) is keyed by a directory-derived id for non-git projects, so one directory no longer feeds another; an older shared `projects/global/MEMORY.md` stays on disk and is no longer loaded.

## [0.1.6] - 2026-11-20

### Added

- `supervisor.allow_cross_provider_models` (default off) lets a `model` passed to the supervisor or
  `session create` tool name a model on a provider other than the session's. Model groups and agent
  models from the user's config are always allowed across providers.
- Advisor `no_progress` trigger: consecutive read-only tool calls at the end of the turn (bash, edits and
  delegated work reset it; default 25, high 15, low 0 = off). `experimental.advisor.rearm: true` (default off) lets it fire again after the count grows by its
  threshold.
- Complete DSML calls that survive the text tool-call retry cap run as real tool calls through the normal
  permission path, at most 3 per session (default on; `HORDECODE_DSML_SALVAGE=0` turns it off).
- `HORDECODE_HARNESS_DOCS` and `HORDECODE_HARNESS_EVIDENCE` for the harness gate and aggregate scripts.
- Root-level `steps` config key sets a global step limit (1 to 1000); unset means no limit, matching
  upstream. The command palette offers No limit and presets, and removing the limit deletes the key. An
  agent with its own `steps` keeps it.
- Loop guard (warn only): when three consecutive steps repeat similar tool actions (Jaccard over the tool
  name and normalised input above 0.7), the agent gets one reminder to change approach and the turn
  continues. It fires again only after the streak breaks and re-forms.
- Generated ids carry a 64-bit time field behind a sort mark and stay order-compatible with v1 ids.
- Task contract (armed with `/contract`; caps off by default): safety envelope, caps, git checkpoint and
  unattended defaults, plus the `contract.baseline` arm-time test-count check (on by default).
- `harness.triage` (default off) applies a conservative triage to routine requests.
- Inbox rows carry queued and delivered state.
- Bundled skills are extracted once per data root (a content-hash marker), so startup no longer rewrites the
  skill tree on every run.
- `horde stats --html [path]` writes the same statistics as a self-contained HTML page
  (inline CSS, no network, no script); the path defaults to `horde-stats.html` in the
  current directory and is printed.

### Changed

- A bundled skill improvement is a proposal, not an edit: eval and report write
  `docs/harness/proposals/<run-id>-<skill>.md` with the evidence, the requirement, the
  expected effect and the diff against the bundle, then ask the user. Extraction
  restores any installed skill file whose content differs from the bundle.
- The cron scheduler lock moved from `<project>/.hordecode/.cron-lock` to the global state dir
  (`cron-locks/<hash of the project path>.lock`); nothing is left in the project.
- Harness stage summaries, eval files and the eval summary follow `harness.docs`; the runtime resolves the
  absolute paths, exports them to the shell of harness sessions and their subagents, and keeps run evidence
  out of the docs tree (state dir for a custom `harness.docs`; default layout unchanged). The research agent
  prompt is unchanged.
- The cron scheduler also honours a live legacy `.hordecode/.cron-lock` during an upgrade.
- A turn that ends because the model kept writing a tool call as text says so with a display-only note on the
  message (`HORDECODE_DSML_NOTICE=0` removes the note). Salvage stops at the agent's step budget.
- `script/fork-release.sh verify` runs the installer check under `env -i` with an isolated HOME and a minimal PATH
  (`HORDECODE_VERIFY_PATH` overrides it; proxy and CA variables are dropped, run verify with direct access).
- The task tool description no longer lists the subagent list, which trims the description sent with every
  request.
- `session ask` forks only the main conversation or the peer's own slice, and session asks and workflow agent
  spawns enforce the subagent depth limit and `supervisor.max_subagents`.
- The server no longer exposes the internal prompt source over HTTP.
- Bash path scanning tracks a chained `cd` and stays conservative around `;` and `||`.
- The app's home provider tip and sidebar getting-started lines no longer advertise free models; they ask you
  to connect a provider. The same strings were removed from the locale files, so other languages fall back to
  the English copy.
- The TUI shows sub-cent and plan costs, the diff_open and session_move keybinds work again, the max agent is
  hidden until configured, and a missing provider says to connect one.
- The `session` tool is gated by agent mode.

### Fixed

- Research gates require Phase 3 for FINAL and accept Phase 2 only through `<topic>/INDUSTRY-WAIVER.md`; `research-index.sh` writes one `## Topic Reports` table (HC-22).
- `research-score.sh` scores `ask` from `ask.evidence`, and every stage skill names the artifact the score reads, so an evidence-only run does not lose points to an unnamed deliverable (HC-22 D1/D2).
- Releases up to 0.1.5 shipped research gates that did not require Phase 3 (DEEP-DIVE) or accept the documented Phase 2 waiver, so a topic could be marked FINAL without them.
- A supervisor subagent that settles with a provider error reports the provider message in the tool
  result (`Supervisor assistant failed: <name>: <message>`, one line, at most 300 characters)
  instead of only the error name.
- A `model` chosen by the model in a `supervisor` or `session create` call must stay on the session
  provider; a cross-provider literal is refused with the session provider's models listed. The
  `models` action lists the session provider's models first and marks the others as needing the
  opt-out.
- MiniMax streams that close a tool call before its last argument chunk are repaired before the SDK
  parses them; every other provider's stream is unchanged.
- Overflow compaction no longer drops the user's attachments when replaying the last user turn.
- The prompt image cap now counts image attachments sent as file parts, and the live CLI request path applies it
- Removing a session drops its checkpoint settlement records, runs that cleanup on the removal channel, and
  keeps a writer that is still in flight.
- A checkpoint rebuild inserts its boundary from the same window the freshness check measured, and refuses a
  boundary whose time is unknown.
- A checkpoint writer that settles before a waiting caller starts waiting keeps its outcome for that caller.
- The writer spawn and its record complete inside the spawn mask, so an interrupt cannot leave a paid writer
  running without its record.
- Path containment treats only a whole `..` segment as outside the working directory, so a file named `..foo`
  stays inside.
- The HTML statistics page lists the same rows and numbers as the text output.
- Harness output paths anchor to the project directory when it is not a git repository, instead of the
  filesystem root.
- A model step that ends without a tool call and with a stray tool-markup fragment or a repetition-dominated
  reasoning tail is retried once, and the retried request omits that step's reasoning and fragment.
- Images re-sent from session history are replaced with a placeholder once the inline payload passes 25 MiB,
  down to 15 MiB, oldest first.
- A one-shot CLI run waits for in-flight checkpoint writers before it exits, bounded by the writer's own
  timeout, so a paid writer run is finished and its checkpoint written instead of being discarded. The
  first SIGINT or SIGTERM in that window keeps draining; a second one exits at once (130/143). No new
  writer starts once the drain has begun.
- A checkpoint writer is tracked from the moment it starts, not only once it is running, so a second
  start of the same session cannot build a duplicate paid writer, and the exit drain also waits for a
  writer that is still being prepared. A wait or context rebuild that reports success now always sees
  the checkpoint boundary that writer just wrote.
- Path containment fails closed on Windows cross-drive and cross-share paths, so a child on another
  drive or share is never treated as inside the parent.
- An OpenAI-compatible stream buffers a tool call until its id and name arrive, so a late id stays
  authoritative and a missing id gets one generated id shared by every tool event.
- A bare `context_window_exceeded` code or type is classified as context overflow.
- The displayed session cost drops as soon as a priced message or part is removed (undo, revert or
  delete), without waiting for another prompt.
- The displayed session cost updates after every step and after the advisor part, so the footer and
  sidebar show the current total without waiting for the next prompt.
- The sidebar and Activity "Spent" include the checkpoint writer's child-session spend as part of the
  session cost; `horde stats` still counts each session once.
- Step budgets for spawn, agent and the global budget clamp to 1 to 1000; a global 0 means no limit.
- DeepSeek thinking mode keeps an empty `reasoning_content`.
- A DSML envelope is healed into a real tool call in the stream.
- Compaction rolls back its boundary when no summary lands; the empty-summary check gets a Database.
- Cron task prompts run through the mounted service.
- Goals persist in session storage and in memory when storage fails; `Goal.runGate` fails open on a judge
  failure.
- Harness: the HarnessEnv store is bounded, a deleted session's mapping is cleared, the session's own evidence
  dir is granted without an external_directory ask, and only the harness agent gets the resolved harness paths.
- Advisor: the read-only tool id list is real, pending parts do not count, and no_progress counts only
  consecutive read-only calls.
- Checkpoint rebuilds now actually shrink the model view: the loop's message filter treats a `checkpoint`
  part as a context boundary, matching MiMo. A rebuild uses an existing checkpoint only when it covers the
  history it replaces; a stale one is refreshed within the writer wait, and when no fresh checkpoint can
  bound the context the turn falls back to plain compaction. Repeated overflow no longer grows the context.
  The checkpoint watermark advances only when the writer rewrote `checkpoint.md`, and a request at the same
  token level as a running writer is dropped instead of queued, so no duplicate startup writer runs.
- The loop guard ignores descriptive label fields (`description`, `reason`, `title`, `label`), so steps that
  differ only in wording warn as the same action.
- The advisor's `context_percent` uses the same effective window as the overflow check instead of the raw model
  limit, and a read of a file not read before in the turn counts as progress for `no_progress`. The advisor
  call's cost is added to the session cost, so the displayed total matches the sum of the assistant messages.
- The shell tool test sets its own `HORDECODE_HARNESS_DOCS` and `HORDECODE_HARNESS_EVIDENCE`, so a harness
  session's environment no longer fails it.
- Concurrent inbox drains are serialized.
- Supervisor validation errors show a complete, valid call.
- Task model arguments accept valid shapes and field names.
- TUI task and todo panels scope to the current request, and auto-approve stays session-scoped.
- The installer banner is truthful and the npm Windows upgrade works.
- Web: the embedded-UI flag comes from RuntimeFlags, a missing embedded UI fails clearly, and dead update
  command references are gone.
- The models catalog degrades to an empty catalog when the models host cannot be fetched instead of failing.
- Same-millisecond ids stay increasing, and ids minted either side of the 2026-08-14 time-field wrap sort by
  creation order.
- Builds honour the explicit version override.
- The harness merge gate no longer exits silently when the eval JSON path is missing.
- Plugin display notices sent as ignored messages (for example context-pruning plugins) no longer start a
  new turn.

### Removed

- The workflow worktree package (`packages/worktree`) is merged onto the opencode worktree service.
- `memory_recall` is retired; searching is part of `memory`.
- `codesearch` and its permission key.
- `packages/team` and its mounts.
- Dead code: 18 environment flags with no consumer, the orphaned mcp-exa module, 13 orphaned TUI files, the
  unreachable UI route module, dead update and voice strings, the unused `serveUIEffect` client parameter,
  and the dead `notifyParentOnComplete` parameter.

### Security

- Installed harness and research skill files are read-only: edit, write, apply_patch,
  multiedit and notebook_edit are denied on `harness/` and `research/` under the data
  root (no prompt, and no user or session rule can relax it). Shell redirection into
  those roots asks `installed_skill_write`. Reading stays allowed, and user-authored
  skill directories stay writable.
- Ask before running code from a project directory: project plugins, hooks, tools,
  MCP/LSP/formatter commands, provider npm packages, the `shell` value and project
  workflows are skipped until the project is trusted; `--trust` records the same trust
  as the TUI prompt.

## [0.1.5] - 2026-11-03

### Added

- `session merge <id> [--into <branch>]` merges an isolated child's branch after a conflict check; it asks
  permission, refuses on conflicts and refuses a detached main checkout unless a target is named.
- DSML tool calls (DeepSeek V3.2/V4 markup written as text) are detected when a step ends with them.
- `experimental.openTelemetryContent` (off by default): prompt and response text is recorded in OpenTelemetry
  spans only when it is `true`.
- Tests and a `test` script for the fork packages `agent`, `control-plane`, `shared`, `task`, `team`, `worktree`
  and `memory`; the `project` package gains tests for project ids, workspace trust and the directory guard.

### Changed

- Base: opencode 1.19.5 (PARITY files copied, FORK_DELTA files merged, marker commit recorded).
- Root sessions stop-gate on open tasks: a stop with open or in-progress tasks is nudged back to work, up to
  three times, then allowed with a warning.
- `session cancel` keeps an isolated child's worktree and branch when it holds uncommitted or unmerged work and
  says so; `--force` discards it. The output reports removed, kept or failed truthfully.
- A fresh worktree is populated before `Worktree.createFromInfo` returns; only start scripts run in the
  background. A child's task names its branch and tells it to commit.
- The orchestrator prompt names the real branch prefix `opencode/`.
- The loop-iteration log lines `rl:iter` and `loop`, the per-step `replay` line and the max-mode `max step`
  lines are written at debug level.
- The `experimental.try_best` description says the detector runs only when `HORDECODE_ENABLE_TRY_BEST_HANDOFF`
  is set; `multiedit` is documented as having no read guard.
- The Advisor on/off toggle is runtime only and is never written to the global config, so switching it does not
  dispose the running instances; model, sensitivity and notes are still saved.
- The permission audit log keeps a head record (`<log>.head`, first and last line hash). `horde debug audit-verify`
  reports a cut tail, a missing oldest file or a missing head. An audit log written before 0.1.5 reports
  "head record missing" until the next logged decision writes the head. Probes answered by a deny rule are logged.
- The sidebar Telemetry header counts `steps` and the Activity panel counts `Prompts`.
- Harness and research skills are listed and loadable only in the Harness and Research agents, as MiMo Code does
  for its compose skills. Build, Plan and subagents no longer carry the 31 pipeline skill descriptions in every
  request (about 3k tokens each).

### Fixed

- `horde run` without `--model` no longer fails with "Unexpected server error" when none of the providers named in
  the `provider` config block has loaded: the default model falls back to a loaded provider that has models.
- The research gate, score and aggregate scripts know the `plan` phase that SKILL.md lists, so a run that follows
  step 3 can pass its own gate.
- `run` ends within 5 seconds if disposing the instance hangs after the answer was printed.
- `memory_gc` results stick: a duplicate or retention row removed by gc stays out of the index until its file
  changes (the markdown files are never deleted), instead of being re-indexed by the next search.
- Plugin installs apply the project and user `.npmrc` (omit, registry, auth); `webfetch` and its SSRF check are
  testable without DNS; bundled skills are extracted concurrently; the first memory embedding check no longer
  blocks while the model library loads.
- `session create` peers obey the subagent depth limit and count toward `supervisor.max_subagents` while their
  first turn runs; a refusal happens before any worktree is created.
- Supervisor rows orphaned by a restart name how to resume them (`supervisor` run with the id, `send` for a
  peer, a new message for a main row).
- Idle sidebar timers: the subagent panel arms one timeout to the next row expiry, the cache line ticks only
  while the prompt cache is warm, and in-progress task spinners stop while their session is idle.
- Polling timers stop while a session is idle: the supervisor re-fetch, the workflow run poll after the run ends,
  the home background when motion is off, and the cron scheduler's task scan while no task exists.
- A global config write no longer interrupts running turns: instance disposal waits until no session is busy.
- The read-before-edit guard keeps a per-session ledger (path, mtime, size) that survives compaction, counts
  writes and edits, and refuses an edit of a file changed on disk since it was last read or written.
- A step that ends with DSML tool-call text is re-prompted (up to `HORDECODE_TEXT_TOOL_CALL_RETRY_LIMIT`) instead
  of ending the turn; the detector accepts every observed DeepSeek variant (one or two ASCII or full-width bars,
  `calls` or `function_calls`).
- Instance disposal after a global config write logs its source and, if sessions stay busy for 10 minutes, warns
  once and keeps waiting; running turns are never cut off.
- `memory_gc` and prune drop the vector cache entry of each removed row, and an index pass embeds rows that were
  stored while no embedding provider was ready (16 per pass).
- Memory search with `scope`, `scope_id` or `type` (`memory`, `memory_recall`) no longer returns rows from other
  scopes that only the semantic (vector) branch found; they get the same filter as the keyword branch.
- `memory_gc` removes a duplicate only when its body matches a newer row with the same fingerprint, so two
  different notes with the same size and modification time are both kept.
- The sidebar task spinner runs while the session or one of its subagents works.
- A sidebar task row that moves to done in place shows its check mark; the marker used to keep the glyph it was
  first drawn with.
- Sidebar Telemetry values and the prompt footer labels no longer wrap, which had left a blank line under Tokens,
  overlapping Tools and Speed rows, and words split across lines in a narrow home prompt.
- LICENSE carries the MIT notices of the projects the harness skills and prompt derive from, through MiMo Code's
  compose: "superpowers" by Jesse Vincent and "andrej-karpathy-skills" by multica-ai. The harness and research skill
  directories hold the same notices.

## [0.1.4] - 2026-10-27

### Added

- Experimental features are switched on from the config: `experimental.switches` turns on `workspaces`,
  `orchestrator`, `workflow_tool`, `cron`, `permission_audit`, `sandbox` and `hashline` from the global config
  file. The **Hordecode features** dialog (Ctrl+P, System) edits these switches and the memory embedding setting
  together. Changes apply after a restart, and an environment variable that is set still wins over the config.
- Guardrail profile: Ctrl+P, Agent, **Guardrail profile** switches between `careful`, `normal` and `auto`. Careful
  asks before edits, shell commands and web fetches even when your rules allow them. A pattern the session has
  already approved is not asked again, and deny rules still win. The choice is remembered per project and restored
  on start. Subagents inherit careful mode and only the approvals their parent gave.
- Hash-chained permission audit log: each line of the permission log carries the SHA-256 of the line before it,
  and the chain continues across rotation. `horde debug audit-verify` walks the files oldest first and reports the
  first line that does not match. Lines written before this change are counted as legacy.
- `model` in the config accepts a model group name such as `standard` and uses that group's default member. An
  unknown name logs a warning and the normal default applies.
- Unknown config keys are logged at startup with a did-you-mean suggestion. Loading is unchanged, and
  `horde debug config` lists them on stderr.
- `horde mcp remove <name>` (alias `rm`) deletes an MCP server entry from the config file that holds it and keeps
  the comments in that file. Stored OAuth credentials stay; `horde mcp logout` removes them.
- Saved workflows run by name: the workflow tool accepts a name that is not a built-in workflow and runs
  `.hordecode/workflows/<name>.js`, or `.claude/workflows/<name>.js` when that file is absent. Built-in workflows
  keep their names.
- OpenTelemetry endpoints are set per signal: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
  `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` and `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` are used as full URLs, the common
  endpoint gets `/v1/<signal>` appended, and `OTEL_SDK_DISABLED=true` turns every signal off.
- OpenTelemetry traces and metrics for model calls. Each model step is a `chat <model>` span with token usage,
  cost, latency, time to first token and the finish reason. Supervisor spawn spans carry the mode, agent type,
  context mode and session ids. Model-call metrics (`gen_ai.client.token.usage`, `hordecode.chat.cost`,
  `hordecode.chat.duration`) are attributed by provider and model and exported every 30 seconds. No prompt text,
  file paths or tool arguments are exported.
- Hashline edits (opt-in with `HORDECODE_HASHLINE=1` or the `hashline` switch): `hashline_read` returns a tagged,
  numbered view of a file, and `hashline_edit` applies replace, delete, insert_before and insert_after by line
  number, guarded by the file tag. A file that changed since the read is rejected with a hint to read it again.
  Each successful edit reports a New tag, so edits can chain.
- Advisor (experimental, off by default): `experimental.advisor` enables a second model that reviews the current
  task when the work looks risky, such as many files touched, failed tool calls (including shell commands that exit
  non-zero), a repeated error or high context use. It leaves short nit, concern or blocker notes that the agent
  sees in its next model call, and its cost is added to that step. Primary sessions only. The **Advisor** command
  (`/advisor`) turns it on or off, picks its model from the connected providers, sets the sensitivity (low,
  default or high) and chooses whether nits are shown. Changes apply without a restart.
- Advisor reviews are shown in the conversation: an **Advisor** row lists the notes by severity, says when a
  review found nothing, and says "review failed" with the reason when the advisor model is unavailable or its
  call fails. The prompt footer shows `advisor` while it is on. The row is display only and is not sent to the
  model again.
- Unknown config keys are announced once after startup with a warning toast. **View status** lists the
  OpenTelemetry endpoints the server exports to, or "No OpenTelemetry export". Both come from the new
  `GET /hordecode/diagnostics` route.
- `hashline_read` and `hashline_edit` are shown like Read and Edit, so a hashline edit shows its diff.

### Changed

- `checkpoint.max_writer_failures` has no effect, and the schema says so. The key is kept so existing configs load.

### Fixed

- Generated session titles drop text up to an unpaired closing think tag, a leading `Title:` label and matching
  surrounding quotes, so an answer such as `Title: Ready` no longer becomes the session name.
- `experimental.primary_tools` applies to subagents started through the supervisor tool. System-spawned helpers
  (checkpoint writer, dream and distill) are exempt.
- Values from `experimental.switches` take effect in the compiled binary. The switched flags are read when they
  are used, not at import time.
- The `HORDECODE_EXPERIMENTAL_*` variables are read by the server as well, and `HORDECODE_` is checked before
  `OPENCODE_` everywhere. Workspaces (Warp) work on both sides when only the Hordecode variable is set.
- Enter saves the **Hordecode features** and **modalities** dialogs. Enter also confirms the alert, help,
  workspace-unavailable and session-delete-failed dialogs.
- The command palette hides commands that are disabled in the current state, such as Warp without the workspaces
  switch and Copy worktree path outside a worktree.
- The **Login** and **Logout** commands are removed. Providers are connected through **Connect provider**. The
  logo design command is removed too, because it saved a value that nothing read.
- The generated `.hordecode/.gitignore` lists the cron runtime files (`.cron-lock`, `scheduled_tasks.json` and
  `session_scheduled_tasks.json`), so they stay out of `git status`. Existing `.gitignore` files are not rewritten.
- Model group names resolve in agent models, command models (including the command input model), supervisor
  spawns, compaction and titles. An unknown group logs a warning and falls back instead of failing the prompt or
  the tool.
- The last span batch is sent before the CLI exits, so short commands such as `horde run` keep their final spans.
- A deny rule for `edit` also hides `multiedit` and `hashline_edit` from agents.
- The arrow keys move the selection in the **Hordecode features** and **modalities** dialogs. Before, Space
  always toggled the first row.
- Cancelling a running subagent no longer prints an `InstanceRef` warning over the prompt; background
  follow-ups of the supervisor and session status log to the log file.
- Activity > Tools shows the average call time in whole milliseconds.
- A non-Error value thrown during the SSRF guard's DNS lookup now produces the DNS failure error instead of a
  TypeError.

## [0.1.3] - 2026-10-25

### Added

- Credential files are protected: the file tools and shell commands cannot read or write `auth.json` or
  `mcp-auth.json` in the data directory. The rule is applied after user, session and agent rules, so an allow
  rule or an "always" approval does not relax it. It follows symlinks and hard links and recognizes quoted
  words, `~`, environment variables and globs in shell commands.
- An optional permission audit log: set `HORDECODE_PERMISSION_AUDIT=1` and every permission decision and
  reply is written as one JSON line to `<data>/log/permission.jsonl`, with credentials in command patterns
  redacted. The file rotates at 5 MiB (`HORDECODE_PERMISSION_AUDIT_MAX_BYTES`) and keeps three older files.
- Plugins can observe permission decisions: the `permission.ask` hook runs after each decision with the final
  status (`allow` or `deny`). It reports only; the decision stays with the permission system.
- Optional command sandbox for the shell tool on Linux. Set `HORDECODE_SANDBOX=auto` to use bubblewrap when it
  is installed, or `required` to refuse to run commands without it. Commands then see the project directory
  read-write and the rest of the system read-only, with no network unless `HORDECODE_SANDBOX_NETWORK=host`.
  The default is off, which behaves exactly as before.
- A Cache line in the sidebar for Anthropic models: `Cache   warm 03:41` shows the time left of the prompt cache
  entry, and `Cache   cold  next turn re-caches ~190K tokens (~$0.48)` tells you what the next request will write.
  A warning is logged when the cache is not read on two consecutive large turns.
- A `cachePromptTTL` model setting (`"5m"` or `"1h"`) for Anthropic and OpenRouter models, and the 5 minute and
  1 hour split of cache writes is stored with each response when Anthropic reports it.
- On-device embeddings for hybrid memory search (`memory.embedding: true`) work on Linux, Windows and macOS on
  Apple silicon; musl Linux and macOS on Intel keep keyword search.
- The `default_agent` setting is honored when the terminal UI starts.
- Auto-approve is remembered per project and restored with a short notice when you reopen the project.
- The desktop app has a new Hordecode icon (a letter H) for the release, beta and dev channels on macOS,
  Windows and Linux, and the Windows executable carries the same icon with the product name, company and version
  in its file properties.
- Database maintenance at startup: `PRAGMA optimize` runs when the database opens, and a large write-ahead log
  is truncated. `HORDECODE_DB_MAINTENANCE=0` turns it off; `HORDECODE_DB_VACUUM=1` adds a bounded `VACUUM`.
- A `session.compaction.failed` event reports a compaction that could not fit the context and a loop that
  compacted repeatedly without progress.
- The bundled `drive-hordecode` skill ships its `scripts/wait-for-text.sh` helper and shows how to use it
  (bash and tmux required).
- [Docs] Pages for the supervisor, task, workflow, cron, skill and memory tools.

### Changed

- The core, CLI, server, TUI and support packages follow opencode 1.19.4 (from 1.19.3): the Bun 1.4.4
  toolchain, `@ff-labs/fff-bun` 0.10.5, and cross builds that install the native packages for both libc
  variants. Hordecode keeps its own update flow.
- The web app, the desktop app and the shared UI packages follow opencode 1.19.4 (from 1.17.18), including
  the v2 session views, plural-aware UI text and the new markdown renderer.
- Desktop menus, recovery messages and WSL messages read "Hordecode" in every language.
- One hour prompt cache writes are priced at twice the model's input price, as Anthropic bills them; five
  minute writes keep the catalog cache write price.
- A permission request that nobody answers within five minutes now ends with the message "Permission request
  timed out after 300s, command not run." in the transcript and as the tool result; the session continues
  instead of stopping as if you had refused.
- The sidebar lists every modified file again, with long paths shortened from the left.
- A compaction that repeats without a finished step in between stops after two attempts instead of continuing
  until the step limit.
- The documentation site no longer shows the upstream v2 announcement bar.
- Agents are told to read files with Read, Glob and Grep and to change them with Edit and Write instead of shell
  commands such as `cat`, `sed` or heredocs.

### Fixed

- The terminal UI no longer stops with "bootstrap timed out" in terminals that answer its color queries at
  once, such as Konsole.
- A `bash` deny rule such as `"rm *": "deny"` blocks a delete command again instead of asking, and an
  `external_directory` deny rule blocks deletes outside the project too.
- A shell command whose directory is a symlink that leads out of the project now asks for the external
  directory permission, like any other path outside the project.
- Task operations on an unknown task id (`block`, `unblock`, `done`, `abandon`, `rename`) answer
  `Task <id> not found. Use task list to see valid task IDs, or task create to add one.`
- The `drive-hordecode` skill no longer points at a helper script that was missing from the bundle.
- Importing the project package on its own no longer fails with an initialization error.
- macOS builds keep a consistent code signature after the build path is removed from the binary.
- The desktop type check uses the same compiler as upstream, so it no longer reports errors that upstream's
  does not.

## [0.1.2] - 2026-10-20

### Added

- Auto-approve applies to the whole running process: the TUI toggle (**Enable auto-approve
  permissions**) and `horde --auto` now also cover requests raised by subagents, pending
  requests are released when the mode is switched on, and the server exposes the switch at
  `GET`/`POST /permission/skip-all`. Explicit `deny` rules still win. Requests that always
  ask, such as a deleting shell command, still prompt; when nobody answers within 60 seconds
  (`HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS`) the request is rejected with a message that
  tells the model to skip that step and continue.
- The harness skills ship their evidence gate: every harness run mints a run id, each phase
  writes its evidence under `.hordecode/harness/evidence/<run-id>/`, and the gate script
  checks that evidence before the next phase, with eval results under `docs/harness/eval/`.
  The merge skill runs the merge gate and the deliberate skill records its reasoning there.
- The research skills ship their evidence gate and scoring: each phase (scope, gather,
  verify, filter, synthesize, decide, eval) writes `<phase>.evidence` under
  `findings/<run-id>/` and runs the research gate; phase scores measure the structure of the
  deliverable and its evidence file, not vocabulary. Research subagents are dispatched through
  the supervisor tool with role templates (researcher, auditor, reviser); research decisions
  are recorded in project memory with `memory_add`; the research methodology standard is
  bundled and linked from the research skill.

### Changed

- The core, CLI, server, TUI and support packages follow opencode 1.19.3 (from 1.18.34 via
  1.18.35, 1.19.0, 1.19.1 and 1.19.2): Copilot reasoning handling, C++ module file
  highlighting, the OpenAI ultrafast service tier, the pty connect order, model variants built
  from configured reasoning options, @ai-sdk/xai 3.0.139 and gitlab-ai-provider 6.19.0.
  Hordecode keeps its own update flow.
- Session sharing is removed, as upstream discontinued it: `/share`, `/unshare` and
  `horde run --share` are gone, and `horde import` reads session JSON files.
- Update checks never install anything: a newer version shows the update notice and installs
  only when you confirm it or run `horde upgrade` (previously a newer patch release installed
  itself in the background).
- Every `HORDECODE_*` environment switch that has an `OPENCODE_*` twin is honored, with the
  `HORDECODE_*` value first; `HORDECODE_DISABLE_AUTOUPDATE` and `HORDECODE_DISABLE_MODELS_FETCH`
  had no effect before.
- The install script verifies the downloaded archive against the release's `SHA256SUMS`
  before extracting it, and takes the archive, checksum and version from one release.
- The memory embedding runtime loads when semantic search first starts instead of at
  startup.
- npm installs hard-link the embedding runtime next to the binary instead of copying it,
  about 70 MiB less disk use on linux-x64.
- The legacy model catalog loader no longer fetches models.dev at startup; the catalog comes
  from one source and is cached in one file.
- `horde github run` uses the token broker set in `OIDC_BASE_URL`, or `GITHUB_TOKEN` with
  `use_github_token: true`; `horde github install` explains that setup and changes no files.
- Model requests identify Hordecode: the default `User-Agent` is `hordecode/<version>`, and
  the attribution headers sent to OpenRouter, Vercel, LLM Gateway, ZenMux, Kilo and Cerebras
  name Hordecode (`https://hordecode.com/`). Providers hosted by opencode and the provider
  integrations carried unchanged from upstream (GitHub Copilot, ChatGPT sign-in, xAI, Azure,
  DigitalOcean, Snowflake, NVIDIA billing) keep the opencode identity.
- Supervisors delegate through nested subagents three levels deep by default (main agent,
  coordinating supervisor, workers, helpers); `subagent_depth` sets it from 0 to 8. Only
  subagent links count toward the depth; peers do not.
- The supervisor tool runs up to 8 subagents at once in a session and the sessions under it;
  `supervisor.max_subagents` raises this up to 16. Workflow agents keep their own limit
  (`workflow.maxConcurrentAgents`).
- A subagent's step limit is applied: the agent's `steps`, else 100. The loop ends after the
  last allowed step even if the model asks for more tools.
- The supervisor tool's `context` option accepts `none` and `state`. `full` is rejected: it
  never worked, so it is no longer offered.
- Recurring cron jobs are removed once they come due more than 7 days after creation, unless
  the job is created with `permanent: true`; the last run still fires. Loop jobs end the same
  way, 7 days after they were first armed. The cron tool description now says so.

### Fixed

- `supervisor run` honors its `timeout_ms` and a cancelled parent: the call returns when the
  timeout or the cancel comes, instead of waiting for the subagent to finish.
- Cancelling a subagent resolves its result as cancelled, also when the cancel arrives before
  the subagent's first step has started.
- `supervisor wait` returns the subagent's final result, after its preStop and completion
  checks, not the output of its first turn.
- A subagent's child session is titled with its task description (or its agent name when the
  description is empty) and the agent marker; long tasks are no longer cut mid-word.
- `memory_session` respects `memory.disable_write`, like the other memory writes.
- The `memory_recall` description, the session `list` description and the supervisor tool's
  operation list match what the tools do (the list now includes `models`).
- Subagent notifications and messages reach the right supervisor: tools know the calling
  supervisor's id, so a peer's or nested subagent's completion notice, a workflow's terminal
  notice and a subagent's `send` without a target go to the caller instead of being dropped
  or landing in the subagent's own session; tasks a subagent creates are owned by that
  subagent.
- The stuck-subagent notice goes to the parent session instead of the stuck subagent.
- An interrupt cancels running subagents at every nesting level, not only direct children.
- A nested subagent can bind a task owned by an ancestor session with `task_id`.
- The session tool reports a subagent child's status, lists it as a subagent in the
  dashboard, and cancels its row.
- Supervisor ids are unique per project (`general-1`, `general-2`, ...), so two root
  sessions no longer hand out the same id.
- A child session created with an explicit directory records that directory.

- Permission prompts raised by a subagent reach the parent TUI instead of being denied as if
  the subagent ran unattended; an explicit approval granted to a background subagent is
  honoured, and a request denied because nobody can answer says so in its message.
- Research mode runs its phases in the order the research skill describes: review, verify,
  report, merge, then eval.
- Every research skill carries a description, so the research skills are listed in the skill
  tool and in the mode's skill list.
- The harness and research skill bundles are complete: skill paths, the validation phase, the
  debug example and the research eval skill match their sources, and the harness preferences
  file is described by the data directory instead of a fixed home path.

## [0.1.1] - 2026-10-13

First version on npm (`npm install -g hordecode`). 0.1.0 was published
incompletely on 2026-09-18 (one platform package of twelve), withdrawn the
same day, and its version number is retired by the registry.

### Security

- Scheduled shell commands need approval. A task read from
  `.hordecode/scheduled_tasks.json` runs its `shell` command only after the
  same command was scheduled through the `cron` tool and approved through the
  `bash` permission in the running process; a task file committed to a
  repository can no longer run commands on its own. Unapproved commands are
  reported in the session and not executed.
- Memory writes validate `scope`, `scope_id`, `type` and the session thread id
  as single path segments and check that the target stays inside the memory
  root, so crafted values cannot write outside it.
- Workflow workspaces resolve symlinks before the containment check, so a
  symlink inside a workspace cannot point a workflow outside it.

### Added

- npm distribution: meta package `hordecode` with one optional dependency per
  platform (linux, darwin, windows; x64 and arm64; glibc and musl; baseline
  variants for CPUs without AVX2).
- `horde upgrade` for npm, pnpm and bun installs: resolves the current
  version from the configured npm registry and reinstalls `hordecode@<version>`.

### Changed

- New project files are written under `.hordecode/` and a new config defaults
  to `hordecode.json`; `hordecode.json` and `.hordecode/` are discovered by
  both config loaders.
- The core, CLI, server, TUI and support packages follow opencode 1.18.34
  (from 1.17.18 via 1.18.15), including upstream's provider, compaction,
  retry and TUI changes. The web, desktop and UI packages stay at 1.17.18
  until their own port.
- Internal identifiers that had been renamed (Effect service keys, keymap
  symbols, command ids) use upstream's names again, so opencode plugins that
  reference them keep working; user-visible text stays Hordecode.
- The TUI brand line reads HordeCode with the accent bullet.
- Release lookups use the GitHub API endpoint (`api.github.com`) instead of
  the HTML release page, in both the CLI and the install script.
- The publish script refuses to start unless `dist/` holds all twelve platform
  packages at the release version.
- Chocolatey, Scoop and Homebrew remain unsupported; the messages no longer
  name a version.

### Fixed

- Scheduled prompts are delivered again: a cron fire ran outside the session's
  instance, so the follow-up session write used the working directory as the
  project id and failed with a database error.
- Each checkpoint write creates one hidden writer session again instead of an
  empty, visible session with the writer nested under it; the `session` tool's
  `list` and `dashboard` no longer show checkpoint writer sessions.
- A supervisor run that finishes without error is labelled `success` when the
  agent was never asked for a status header (for example `explore`), instead
  of `unknown`; `unknown` now only means an agent that was asked for a status
  header did not give one.
- `session` cancel no longer deletes a child's directory: it removes a
  worktree only when the directory is a git worktree under Hordecode's own
  worktree root; a child running in a plain subdirectory of a repository
  was removed recursively before.
- `supervisor wait` and group joins return the finished subagent's result
  text again; they looked for it under an agent id that is never stored.
- Interrupting a session cancels only its running or pending subagents; a
  subagent that already finished keeps its outcome, and a cancel never
  turns a delivered success into "cancelled". A turn that completes after a
  cancel keeps the cancelled outcome, and no follow-up turns run after it.
- A subagent spawned for a task (`task_id`) can write that task's progress
  journal and close the task: the task id now reaches the tool context, the
  journal is written under the session that owns the task, and the task
  tool finds the task in the parent session. Previously the journal write
  was refused, the subagent spent extra turns on it and reported "blocked".
- A supervisor's tool list (for example the checkpoint writer's) is
  enforced; a call to a tool outside the list is rejected.
- `supervisor run`/`spawn` with `supervisor_id` resume a finished subagent
  in its own session with its previous messages, as opencode's task resume
  does. An unknown id, a subagent that is still running, or a persistent
  peer return an explicit error instead of silently starting a fresh
  subagent.
- The `memory_session` tool description points to `memory_recall` for
  searching episodes (`scope=episodic`); the `memory` tool does not take that
  scope.
- Durations of a day or more show the right day and hour counts.
- A saved `opencode` theme loads again instead of silently falling back.
- Copying text in a TUI dialog no longer closes the dialog and drops the
  selection.
- The free-tier check and the home tips compare against the real `opencode`
  provider id.
- The TUI editor integration reads `HORDECODE_EDITOR_SSE_PORT` with
  `OPENCODE_EDITOR_SSE_PORT` as a fallback; the crash screen links to this
  project's issue tracker.
- Opening a session no longer writes a debug log to the temp directory.
- Databases created by older builds migrate without a drizzle journal error.
- The opencode free tier is not offered any more: opencode's server serves
  it only to the opencode client, so the free (cost 0) Zen models are hidden
  from the catalog even with a key, as MiMo Code does. Paid opencode models
  stay available with a key or login; opencode-go is unchanged. Without
  credentials every opencode model stays disabled, the TUI opens the provider
  dialog, and `horde run` reports "No provider configured".
- Session title generation runs in a forked fiber instead of blocking the
  first turn for up to 10 s.
- The chronological session prefix is forked by message position, not id order.
- Truncation files expire by modification time instead of the id timestamp.
- Undefined environment entries are dropped before the TUI worker spawns.
- MCP JSON-RPC error responses are treated as responses in the SDK patch.
- The CLI loads readline with a dynamic import; the background dependency
  install is joined before the embedding check exits.
- postinstall writes the real binary over the `.exe` placeholders on every
  platform.
- `edit` and `notebook_edit` accept a file as read once the `read` tool has
  returned it; the read-before-edit gate looked for the MiMo input key
  (`file_path`) while the read tool records `filePath`, so every edit of an
  existing file was rejected.
- `change_directory` and `view_image` no longer fail with "No context found
  for instance"; the session working directory falls back to the tool's own
  instance directory instead of the async-local Instance context.
- A directory set with `change_directory` is honoured by `read`, `write`,
  `edit`, `glob`, `grep`, `apply_patch`, `notebook_edit` and the shell tool
  when they resolve relative paths, as the tool description promises.
- The `codesearch` tool (an Exa-backed tool inherited from MiMo Code that
  Exa's server no longer serves by default) is not registered any more; add
  your own MCP server for code search.
- The built-in configuration skill is `customize-hordecode` (slash
  `/customize-hordecode`).
- `memory_gc` reports the retention sweep as `removedRetention`, so
  `totalRemoved` equals the sum of the reported counts.
- The provider connect dialog's API-key prompt for OpenCode Zen and OpenCode
  Go shows upstream's text again instead of a rebranded copy that pointed at
  products that do not exist; both providers stay available with an API key.
- The TUI "Open docs" command opens hordecode.com/docs instead of the
  opencode documentation.
- New and migrated config files get `"$schema": "https://hordecode.com/config.json"`,
  the schema that knows the fork's keys, instead of opencode's schema URL.
- The sidebar Subagents panel drops finished rows (completed, failed,
  cancelled) one minute after their last status change, so it shows live
  work; the subagent dialog (`ctrl+x down`) still lists them.
- Sidebar rows no longer wrap: subagent and task rows are cut to one line,
  the Telemetry tools line drops the "ok" count when errors are shown, the
  prompt footer hints never break mid-phrase, instruction files are shown
  relative to the session directory, and the session's own "main" registration
  no longer appears as a subagent row. The timing panel is titled Activity.
- The sidebar Activity panel has three tabs: Overview (uptime, turns, model
  time, tool time, spent, live operation), Tools (per-tool calls, average and
  longest duration, errors) and Tokens (in/out, reasoning and cache reads per
  agent); `ctrl+x a` cycles the tabs from the keyboard.
- `session join` no longer reports children that are still working as
  "unknown (no registered supervisor)" when the join times out; they are
  listed as still running with their status and turn count, and "unknown"
  is reserved for ids with no registry row.
- The checkpoint writer starts again: the runtime session layer now provides
  the request-prefix capture the writer needs (it was only wired in the
  unmounted core layer, so every threshold logged "prefixCaptureRef not set,
  skipping" and no checkpoint was ever written).

### Platforms

- All twelve targets are built. darwin-x64 ships without the on-device
  embedding index (onnxruntime-node 1.24.3 has no darwin/x64 binding);
  linux-x64 remains the verified target.

### Known limitations

- Subagents are spawned by the `supervisor` tool, which has no nesting limit
  (MiMo Code 0.1.12 later added a no-nested-delegation guard; Hordecode will
  decide on a limit in a later release). The upstream `subagent_depth` setting
  applies to upstream's task tool and is accepted but has no effect here.
- `horde web` serves the upstream web UI, which still carries opencode
  branding.

## [0.1.0] - 2026-09-13

First Hordecode release. Hordecode is a friendly fork of
[opencode](https://github.com/anomalyco/opencode) at `opencode@1.17.18`
(pinned as `hordecodeBase` in `package.json`), with the harness, supervisor,
inbox, and memory feature set ported on top of the upstream backend.

### Added

- Primary command `horde` with `hordecode` as an alias; no `opencode` entry
  is installed, so an install never shadows upstream opencode on `PATH`.
- Self-update (`horde upgrade`) against Hordecode GitHub Releases.
- Local memory with an optional on-device embedding index (`memory.embedding`,
  off by default; linux-x64 only in this release).

### Compatibility

- OpenCode plugins, the `opencode` model, `OPENCODE_*` environment variables,
  and the legacy `.opencode/` config tree keep working unmodified; every
  `HORDECODE_*` name is read first, then its `OPENCODE_*` twin.

### Platforms

- linux-x64 is the verified target. darwin-arm64, windows-x64, windows-arm64
  and linux-arm64 builds are provided without the embedding index and are
  not yet verified. darwin-x64 is not built in this release.

### Notes

- This is a pre-release; breaking changes may occur before 1.0 without a
  migration path.
- Upstream history is preserved; see `LICENSE` for attribution.
