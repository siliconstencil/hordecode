# Configuration notes

Settings that change how Hordecode prices, caches and asks. Config files are `hordecode.jsonc` or
`hordecode.json` (`opencode.json` also works) in the project or in the global config directory.
Hordecode reads its configuration when a project starts and keeps it for that session of the
project: after editing a file, restart Hordecode or reopen the project.

## Memory, web fetch and server settings (0.1.9)

| Key | Default | Effect |
| --- | --- | --- |
| `memory.start` | `true` (`false` while `memory.disable_write` is true) | Attach project memory to the first turn of a root session. |
| `memory.reinject` | `true` | Attach it again after a checkpoint rebuild or compaction. |
| `memory.rank` | `"lines"` | What stays when memory exceeds the block: `lines`, `query` or `off` (newest first). |
| `memory.pin` | `false` | Re-attach your rule sentences verbatim after a rebuild or compaction. |
| `memory.remind_once` | `false` | One memory recall reminder per context window. |
| `memory.traces` | `false` | Record failures as `trace/` memory files; nothing is added to the context. |
| `permission.webfetch_local` | ask | Fetching a loopback or private address. Only a rule with this exact name (or `HORDECODE_WEBFETCH_ALLOW_LOCAL=1`) allows it without asking; non-interactive runs refuse it. |
| `permission.bash_publish` | ask | A shell command that pushes, publishes or reaches another conversation (`git push`, `npm publish`, writing `gh` commands, `docker push`, `horde peer send` and similar). Rules and limits as for `permission.session_contact`; patterns such as `git push *` work. Each push is asked on its own: "Allow always" is not offered, only such a rule of your own is a standing yes. |
| `permission.session_contact` | ask | An agent reaching a conversation it did not start (`session ask`, `session send`, `peer_send`). Only a rule with this exact name allows it without asking; non-interactive runs refuse it; an untrusted project cannot set it. |
| `permission.session_approval` | ask | An agent answering a child session's pending permission question (`session approve`) or pre-approving its future permission asks (`session grant-approval`). The user is asked first and shown the child and its pending permission or patterns. Rules and limits as for `permission.session_contact`; an untrusted project cannot set it. |
| `server.hosts` | `[]` | Extra Host names a loopback-bound server accepts (reverse proxy or tunnel). Global config only. |

The `HORDECODE_EXPERIMENTAL_MEMORY_{START,REINJECT,RANK,PIN,REMIND,OBSERVE}` variables override the
matching key when set; `0` turns a feature off. A server without `HORDECODE_SERVER_PASSWORD`
generates a password and prints it once at start.

## Settings added or changed in 0.1.7

These keys are new or changed in 0.1.7. A key that is not set uses the default shown, which is the
value the loader applies.

| Key | Default | Effect |
| --- | --- | --- |
| `subagent_depth` | `3` | Deepest subagent nesting (main agent, coordinating supervisor, workers, helpers). Values above 8 are capped at 8; `1` stops subagents from launching subagents. |
| `tool.read.reuse` | `true` | Reuse an earlier read of an unchanged file in the same session (same path, offset, limit, mtime and size) instead of returning its content again, while the earlier output is still visible. |
| `skill.list_description_max` | unset | Cut each skill description in the model-facing list to at most this many characters, counting the ellipsis, at a word boundary. Limits below 4 keep the first characters without a marker. Unset leaves descriptions untouched. |
| `checkpoint.model` | session model | Optional model for the checkpoint writer, `provider/model`. Without it, the writer uses the session's own model. A malformed or unknown value logs a warning and uses the session model; a configured model the provider rejects falls back once to the session model with an info log line. |
| `supervisor.max_subagents` | `8` | Subagents the supervisor tool runs at once in one session tree. Values above 16 are capped at 16. Workflow agents use `workflow.maxConcurrentAgents`. |
| `experimental.uncommitted_hint.enabled` | `false` | Inject a commit reminder at the end of a dirty explicit user turn. Only user-source main turns inject. |
| `compaction.prune` | `true` | Prune old tool outputs. When the key is absent the loader now applies `true`, and the v1 and v2 loaders agree. |
| `notices` | `true` | Show background info notes (toast / transcript note) for background actions and failures. Set false to hide the notes; background work and logs keep running. |
| `db.upkeep` | `true` | Autonomous database upkeep: delete superseded event snapshots in bounded batches when every session is idle. |
| `db.idle_minutes` | `10` | Minutes without a session update before autonomous upkeep may run. |
| `db.batch_size` | `5000` | Rows deleted per upkeep transaction. |
| `db.cycle_budget_ms` | `60000` | Wall-clock budget for one upkeep cycle's delete batches. |
| `db.min_size_mb` | `128` | Skip upkeep until the main database file reaches this size. |
| `db.vacuum` | `"manual"` | `manual` runs VACUUM only through `horde db vacuum`; `auto` is accepted for compatibility and behaves exactly like `manual` (the key changes nothing at runtime): a full VACUUM is never run automatically; idle upkeep always reclaims free pages in bounded incremental steps on `auto_vacuum = INCREMENTAL` databases, whatever this key says; the one-batch reclaim at database open is switched only by `HORDECODE_DB_VACUUM=1` (`OPENCODE_DB_VACUUM=1` also works), and `horde db vacuum` converts a `NONE` database to `INCREMENTAL`. |
| `db.cold_after_days` | `30` | Sessions with no update for this many days may move (part rows and history index rows) to `<database>-cold/YYYY-MM.db` when an archive trigger holds; the session and its messages stay; history and memory search find it through the catalogue; opening it restores it. `0` turns cold storage off. |
| `db.cold_batch_rows` | `1000` | Upper bound of part rows per cold-storage transaction (batches shrink to about 40 ms of lock hold). |
| `db.cold_batch_bytes` | `2097152` | Upper bound of part data bytes per cold-storage transaction. |
| `db.cold_dry_run` | `false` | Count what would move and write nothing. |
| `db.cold_require_backup` | `true` | The first move waits for a verified backup (written automatically when `db.backup_auto` is on). |
| `db.cold_notice` | `true` | Info notes for archive passes: moves, seals, backups (also needs `notices`). |
| `db.hot_soft_bytes` | `4294967296` | Trigger: move once the live file reaches this size. `0` off. |
| `db.hot_hard_bytes` | `8589934592` | Warning note once the live file reaches this size. `0` off. |
| `db.cold_min_eligible_bytes` | `268435456` | Trigger: move once idle sessions hold this many bytes of part data. `0` off. |
| `db.cold_min_eligible_ratio` | `0.15` | Trigger: move once idle sessions hold this share of the live file. `0` off. |
| `db.history_rows_trigger` | `1000000` | Trigger: move once the live history index has more rows. `0` off. |
| `db.history_p95_ms` | `150` | Trigger: move once the p95 of the last 200 history searches passes this. `0` off. |
| `db.seal_after_days` | `7` | Days after month end + `cold_after_days` before a month file is sealed (VACUUM INTO, zstd-3, sha256, verified). |
| `db.backup_auto` | `true` | Verified automatic backups in `<database>-backup/`: before the first move, before each seal, at each new GiB of the live file at most weekly. |
| `db.backup_keep` | `2` | Verified backups kept; the oldest is removed only after a newer one verified. |
| `db.archive_budget_bytes` | `0` | Budget for cold, sealed, event archive and backups together; `0` = min(20 GiB, 10% of the disk). Note at 80%, moves pause at 100%; nothing is deleted. |
| `db.min_free_bytes` | `1073741824` | Below this much free disk every upkeep write pauses with a warning note. |
| `db.event_retention_days` | `30` | Events in closed sessions older than this many days are archived to the sibling `<database>-archive.db` before idle upkeep removes them from the live `event` table. `0` keeps events forever. `horde db status` shows the archive file and its size. |
| `db.archive_retention_days` | `0` | Archived event rows in `<database>-archive.db` older than this many days are deleted by idle upkeep in bounded batches. `0` keeps archived rows forever. |
| `dream.auto` | `false` | Curate project memory by itself from time to time. Uses your model and costs tokens. |
| `dream.session_interval` | `5` | Root sessions created in the project since the last automatic dream before another may run. |
| `dream.token_cap` | `200000` | Maximum input+output tokens for one automatic dream run. |
| `dream.wall_time_ms` | `900000` | Maximum wall time for one automatic dream run (15 minutes). |
| `distill.auto` | `false` | Turn repeated work into skills by itself from time to time. Uses your model and costs tokens. |
| `distill.session_interval` | `10` | Root sessions created in the project since the last automatic distill. |
| `distill.token_cap` | `200000` | Maximum input+output tokens for one automatic distill run. |
| `distill.wall_time_ms` | `900000` | Maximum wall time for one automatic distill run (15 minutes). |
| `peer.enabled` | `false` | Same-machine peer-db/1 channel between Hordecode instances that share one data home. |
| `peer.accept` | `"off"` | Who may deliver a peer message: `off`, `same-directory`, or `allowlist`. |
| `peer.allowlist` | `[]` | Entries used when `peer.accept` is `allowlist`: an absolute path names a directory whose instances are admitted, but the first message from an unknown sender is held for approval; any other non-empty entry is a peer instance id, admitted directly. |

A skill can also opt out of model use with `disable-model-invocation: true` in its frontmatter: the
skill stays out of the model-facing list and skill search, the skill tool refuses it, and the user
can still invoke it.

### Environment flags added in 0.1.7

| Variable | Default | Effect |
| --- | --- | --- |
| `HORDECODE_DISABLE_HARNESS_SKILLS` | off | Skip the harness skill bundle entirely, so no `harness:*` skill is extracted or discovered. Falls back to `OPENCODE_DISABLE_HARNESS_SKILLS`. |
| `HORDECODE_DB_UPKEEP` | on | `0` turns autonomous database upkeep off for the process, on top of `db.upkeep`. Falls back to `OPENCODE_DB_UPKEEP`. |
| `HORDECODE_MCP_TOOL_SEARCH` | `always` | MCP tool search mode: `true`/`1` (always), `auto` (defer once MCP schemas exceed 10% of the context window), `auto:N` (N percent), or `false`/`0` (never). Falls back to `OPENCODE_MCP_TOOL_SEARCH`. |

## Spend limits

`limits.max_cost_usd` caps the USD spent across a session tree: the session itself plus every descendant session, the same total the TUI shows for subagent spend. `limits.daily_max_cost_usd` caps the USD spent across every session that shares this installation's database in one local calendar day, as measured by the server process. Both checks run before each model call, so a turn can overrun a cap by at most the call already in flight.

```json
{
  "limits": {
    "max_cost_usd": 5,
    "daily_max_cost_usd": 25,
    "soft_ratio": 0.8
  }
}
```

- `limits.max_cost_usd` - cap in USD for one session tree. Default: off.
- `limits.daily_max_cost_usd` - cap in USD for all sessions of this installation per local calendar day. The day starts at local midnight of the server process. Default: off.
- `limits.soft_ratio` - fraction of a cap where one short reminder (`Spend: this session tree has used $X of its $Y limit.` or the daily equivalent) is added to the agent's context once per threshold, plus a TUI toast. The daily reminder resets at each local midnight. Default: `0.8`.

At a cap, an interactive session is asked to raise that cap by $5 or stop. A background subagent or a headless `horde run` cannot ask: it ends the turn with a budget error, reports `budget exhausted` to its parent, and no new subagent is spawned while either cap is over its limit. When a tree cap and the daily cap both apply, the one closer to its limit stops the turn first. `contract.max_cost_usd` still works; when both apply, the stricter cap stops the turn first.

## Compaction timeout

`compaction.timeoutMs` caps the total wall time in milliseconds across all compaction attempts for a
session. Default: `600000` (10 minutes). When the cap expires, the context boundary is rolled back and an
error notice is shown, so the session keeps its prior context.

```json
{ "compaction": { "timeoutMs": 600000 } }
```

## MCP timeouts

Each MCP server bounds its requests with four limits in milliseconds:

| Limit | Default | Covers |
| --- | --- | --- |
| `startup` | `30000` | Starting the server, its initial connection and OAuth start/finish |
| `catalog` | `30000` | Listing the server's tools |
| `idle` | `60000` | Inactivity inside one running MCP tool call |
| `execution` | `3600000` | Total wall time for one MCP tool call, prompt or resource read |

Per-server `timeout` may be a plain number, which sets `idle`, or an object with any of the four limits.
Zero and negative values are rejected. The deprecated v2 `timeout.request` field (per server or in the global
`mcp.timeout` object) is accepted as an alias for `execution`; when both are set, `execution` wins. The legacy
global `experimental.mcp_timeout` maps to `catalog` and
`execution`. Claude Code MCP imports map a bare `timeout` to `execution`, matching Claude Code's
whole-call cap. OAuth callback waits up to 5 minutes. When a limit expires, the error names the tool and the
limit setting (`mcp.<server>.timeout.<limit>`).

```json
{
  "mcp": {
    "docs": {
      "type": "remote",
      "url": "https://example.com/mcp",
      "timeout": { "startup": 30000, "catalog": 30000, "idle": 60000, "execution": 3600000 }
    }
  }
}
```

## Model prices

Hordecode takes model prices from the model catalog. If a price is missing or wrong, set your own
for any model. Prices are in US dollars per million tokens:

```json
{
  "provider": {
    "anthropic": {
      "models": {
        "claude-sonnet-5-5": {
          "cost": { "input": 2, "output": 10, "cache_read": 0.2, "cache_write": 2.5 }
        }
      }
    }
  }
}
```

`input` and `output` are required inside `cost`. `cache_read`, `cache_write` and
`context_over_200k` (a second set of the same four prices for prompts above 200K tokens) are
optional. A price you set is used as given.

## Cache lifetime

Anthropic keeps a prompt cache entry for five minutes after each request that reads or writes it.
For long pauses between turns you can ask for a one-hour entry per model:

```json
{ "provider": { "anthropic": { "models": { "claude-sonnet-5-5": { "cachePromptTTL": "1h" } } } } }
```

Allowed values are `"5m"` (the default, the same as leaving the setting out) and `"1h"`. A
one-hour entry costs more to write than a five-minute one, so it pays off when you often return to
a session after more than five minutes. The setting applies to Anthropic and OpenRouter models;
other providers ignore it.

## The TTL and Cache rows

For Anthropic models the sidebar Telemetry panel shows how the prompt cache stands. The `Cache`
row is the hit rate over the session. The `TTL` row shows the state of the last request's entry:

| Row | Meaning |
| --- | --- |
| `TTL     warm 03:41` | The entry is alive for 3 minutes 41 seconds more. The clock counts from the start of the last request and uses the model's lifetime from the section above. |
| `TTL     cold  next turn re-caches ~190K tokens (~$0.48)` | The entry has expired; the next request writes about 190K tokens again at the model's cache-write price. |

No `TTL` row appears before the first cached request or for other providers.

If the cache is not read on two turns in a row with more than 20K tokens of prompt, a warning is
written to the log.

## Default agent

`default_agent` chooses the agent a session starts on. It must be a primary agent that is not
hidden; if it is missing the session starts on `build`. The terminal UI also falls back to `build` when the
name is wrong; over the server API and ACP a wrong name is an error. The terminal UI honors it at
startup, and an agent you pick during a session wins over it.

```json
{ "default_agent": "plan" }
```

## Tools an agent may use

`agent.<name>.tool_allowlist` limits an agent to the listed tool ids, including MCP tools.
`invalid` and `mcp_tool_search` always stay. A subagent started through `supervisor` gets its
agent's list as its spawn whitelist. Without the key the agent keeps every tool its permissions
allow.

```json
{ "agent": { "reviewer": { "mode": "subagent", "tool_allowlist": ["read", "grep", "glob"] } } }
```

## Only the models you list

`provider.<id>.only_configured_models: true` hides every model of that provider that is not in its
`models` map (an empty map hides nothing). Without it, `models` only adds or overrides entries.

```json
{ "provider": { "anthropic": { "only_configured_models": true, "models": { "claude-sonnet-4-6": {} } } } }
```

## Auto-approve lasts for one start

The auto-approve toggle (command palette: "Enable auto-approve permissions") holds until you close Hordecode or turn
it off. It is never switched on again by itself; launch with `--auto` to start with it. The careful profile is
different: it is remembered per project folder, and a short notice says "Careful mode restored for this project".
Permission rules that deny a tool, and confirmations that always require a person (such as deleting files outside
temporary folders), still apply.

## Permission requests that nobody answers

A permission prompt waits five minutes for a reply. If none arrives, the tool call is not run, the
prompt closes, and the session continues. The transcript shows `Permission request timed out after
300s, command not run.` (`tool call not run` for tools other than the shell) and the model receives
the same sentence as the tool result, so it can explain or try another approach. This is a timeout,
not a refusal: it does not count as you denying the action.

## Commands that work outside the project

Tools may touch paths inside the project directory freely. A path outside it, including a
directory reached through a symbolic link that leads out of the project, needs the
`external_directory` permission, which asks by default. A shell line such as
`cd ../other && bun test` asks for `/path/other` first and then for the `bun test` command. To
allow a directory without being asked, list it:

```json
{ "permission": { "external_directory": { "/home/me/shared/*": "allow" } } }
```

A leading `cd` into a directory inside the project does not change which command rule matches:
`cd packages/x && bun test` is matched as `bun test`.

## Experimental switches

`experimental.switches` turns on Hordecode features that are off by default. Set them in the global
config file (the `hordecode.jsonc` in your global config directory):

```json
{ "experimental": { "switches": { "permission_audit": true, "sandbox": true, "hashline": true } } }
```

| Key | Environment variable | Default | Effect |
| --- | --- | --- | --- |
| `workspaces` | `HORDECODE_EXPERIMENTAL_WORKSPACES` | off | Workspaces and Warp, which moves a session into a git worktree |
| `orchestrator` | `HORDECODE_EXPERIMENTAL_ORCHESTRATOR` | off | The orchestrator agent |
| `workflow_tool` | `HORDECODE_EXPERIMENTAL_WORKFLOW_TOOL` | on | Workflows: the `workflow` tool and `/deep-research` |
| `cron` | `HORDECODE_EXPERIMENTAL_CRON` | on | Scheduled jobs and loops: the `cron` tool, `/loops` and due jobs |
| `permission_audit` | `HORDECODE_PERMISSION_AUDIT` | off | The permission audit log |
| `sandbox` | `HORDECODE_SANDBOX` | off | The shell sandbox on Linux (`true` sets `auto`). Only writes inside the project are kept, and the agent is told so after each command; also when no sandbox is available |
| `hashline` | `HORDECODE_HASHLINE` | off | The `hashline_read` and `hashline_edit` tools |

`workflow_tool` and `cron` stay on unless they are set to `false`. The other switches are on only when
set to `true`. An environment variable that is set wins over the config value. `HORDECODE_SANDBOX=required`
is set in the environment only. `HORDECODE_EXPERIMENTAL=true` also turns on `workspaces` and
`orchestrator`.

The switches are read once at startup, so restart Hordecode after you change one. The **Hordecode
features** command (Ctrl+P, then System) edits these switches and the `memory.embedding` and `memory.rerank`
settings, and
asks for a restart when you save. It shows the environment variable next to any row that an environment
variable sets.

## Permission audit log

With `HORDECODE_PERMISSION_AUDIT=1` (or the `permission_audit` switch) every permission decision and reply is
written as one JSON line to `<data>/log/permission.jsonl`. The file rotates at 5 MiB
(`HORDECODE_PERMISSION_AUDIT_MAX_BYTES`) and keeps three older files.

Each line carries `prev`, the SHA-256 of the line before it, and the chain continues across rotation.
`horde debug audit-verify [file]` walks the files oldest first and reports the first line that does not match,
so a line that was edited or removed in the middle of the log is found. Lines written before the chain existed
are counted as legacy.

The chain is a local integrity check without a secret key, which sets its scope:

- Someone who can write the file can also rewrite the whole chain consistently; keep the log where only you can
  write, or copy it elsewhere if you need tamper evidence against other users.
- Lines removed from the end of the newest file leave a shorter, valid chain.
- When the oldest file rotates out, the first remaining line becomes the start of the chain.
- Two Hordecode processes writing to the same log at the same time can interleave lines and break the chain;
  verify reports the first such line.

## OpenTelemetry

Hordecode sends traces, logs and metrics over OTLP/HTTP when an endpoint is set. Nothing is sent without
one.

| Variable | Use |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | The common endpoint. `/v1/traces`, `/v1/logs` and `/v1/metrics` are appended. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | The full URL for traces, used as given. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | The full URL for logs, used as given. |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | The full URL for metrics, used as given. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Comma-separated `key=value` pairs sent with each request. |
| `OTEL_RESOURCE_ATTRIBUTES` | Comma-separated `key=value` resource attributes. |
| `OTEL_SDK_DISABLED=true` | Turns every signal off. |

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

**View status** (Ctrl+X S) lists the endpoints the server exports to, without credentials or query strings,
or "No OpenTelemetry export".

What is exported:

- Traces: one `chat <model>` span per model step, with the `gen_ai.*` token usage attributes, the reasoning
  and cache token counts, `hordecode.cost.usd`, `hordecode.latency_ms`, `hordecode.ttft_ms` and the finish
  reason. Supervisor spawn spans carry `supervisor.mode`, `agent.type`, `context.mode`, `session.id`,
  `parent.session.id` and `supervisor.background`.
- Logs: the Hordecode log records.
- Metrics, exported every 30 seconds: `gen_ai.client.token.usage` (by `gen_ai.token.type`),
  `hordecode.chat.cost` (US dollars) and `hordecode.chat.duration` (milliseconds). The attributes are the
  provider and the model only.

Prompt text, task text, file paths, tool arguments and error messages are never added to spans or metrics.

## Hashline edits

Hashline is an opt-in edit mode that addresses lines by number and checks a tag for the whole file, so an
edit applies only to the text the agent read. Turn it on with `HORDECODE_HASHLINE=1` (or `true`), or with
the `hashline` switch in `experimental.switches`. Two tools are then available:

- `hashline_read` returns a header `[path#tag]` followed by numbered rows (`n:content`). The tag is a short
  hash of the whole file. Binary files are refused, and one view is limited to 40 KB. Use `offset` and
  `limit` to read the rest of a large file.
- `hashline_edit` applies line operations, using the line numbers from the read and the tag from its
  header:

| Op | Effect |
| --- | --- |
| `replace` | Replaces lines `start` to `end` with `lines`. An empty `lines` deletes them. |
| `delete` | Removes lines `start` to `end`. |
| `insert_before` | Inserts `lines` before line `start`. |
| `insert_after` | Inserts `lines` after line `start`. `0` inserts at the top of the file. |

All operations in one call refer to the original numbering, and overlapping operations are rejected. If the
file changed after the read, the edit is rejected and the file is left as it was; read it again. A
successful edit reports a `New tag`, so the next edit can run without another read.

## Advisor

The advisor is an optional second model that reviews the current task when the work looks risky. It is off
by default. When a trigger fires, the advisor reads a compact transcript of the current turn and returns up
to a few short notes, each marked `nit`, `concern` or `blocker`. The notes reach the agent in its next model
call as a reminder, and the cost of the advisor call is added to that step. The advisor runs in primary
sessions only and cannot change files. Model choice follows a chain: `model` first, the optional `fallback`
next, and the session's own model last, so an enabled advisor gets a review when its first model fails. A
model that fails for a permanent cause (credit or quota exhausted, 401/403, model not found) is skipped for
the rest of the session; timeouts, 5xx and rate limits move to the next model for that trigger only. One
60-second wait budget covers the whole chain: each non-final step has at most 20 seconds and the final step
uses the remaining budget. Each review appears in the conversation as an **Advisor** row with its notes or
"reviewed this step, no notes". Each fallback or skip appears as an info note. A failed review shows the
reason in the row and the agent continues without notes. The row is shown to you only; the agent sees the
notes once, in that step. While the advisor is on, the prompt footer shows `+ advisor`; when a fallback
served the last review it shows `+ advisor (backup)`.

The triggers are checked at each step:

- files touched in the current turn
- failed tool calls, including a shell command that exits with a non-zero code
- the same error repeated
- context used, as a percentage of the model's context window

```json
{
  "experimental": {
    "advisor": {
      "enabled": true,
      "model": "anthropic/claude-sonnet-5-5",
      "fallback": "anthropic/claude-haiku-5-5",
      "sensitivity": "default",
      "min_severity": "concern",
      "triggers": { "files_touched": 8, "tool_failures": 3, "same_error": 2, "context_percent": 70, "no_progress": 25 },
      "max_notes": 4,
      "cooldown_steps": 3
    }
  }
}
```

| Key | Meaning |
| --- | --- |
| `enabled` | `true` turns the advisor on in every session. `model` must be set as well. |
| `model` | A `provider/model` value or a model group name. |
| `fallback` | Optional backup advisor model (`provider/model` or a model group) tried when `model` fails. The session's own model always serves last. Default: unset. |
| `sensitivity` | `low`, `default` or `high`. Sets the presets below. |
| `min_severity` | The lowest note that is kept: `nit`, `concern` (the default) or `blocker`. |
| `triggers` | Thresholds for the five triggers. An explicit value overrides the preset. `no_progress` counts consecutive read-only tool calls (read, grep, glob, list, webfetch and similar) at the end of the turn; bash, edits and delegated work (task, supervisor) reset it. |
| `rearm` | `true` lets `no_progress` fire again once its count has grown by its threshold since the last review (or a new streak after a write reaches it). Default `false`: a trigger name fires once per user turn. |
| `max_notes` | The most non-blocker notes kept per review (default 4). Blockers are always kept. |
| `cooldown_steps` | Steps to wait after a review before the next one. An explicit value overrides the preset. |

Presets:

| Sensitivity | `files_touched` | `tool_failures` | `same_error` | `context_percent` | `no_progress` | `cooldown_steps` |
| --- | --- | --- | --- | --- | --- | --- |
| `low` | 12 | 4 | 3 | 85 | 0 (off) | 6 |
| `default` | 8 | 3 | 2 | 70 | 25 | 3 |
| `high` | 5 | 2 | 2 | 60 | 15 | 2 |

A threshold of `0` turns that trigger off. Cooldown and repeat suppression reset on each new user message.
Within a turn, a review does not repeat for the same triggers, only when a new trigger joins them.

The **Advisor** command (palette: Advisor, or `/advisor`) turns the advisor on or off, picks its model from
the connected providers, sets the sensitivity and switches the notes between all notes and concerns and
blockers only. Changes apply without a restart. Turning it on or off there applies to the running `horde`
only and is not saved, so a new terminal starts with the configured value (off unless `enabled` is `true`).
The model, fallback, sensitivity and notes choices are saved to the global config. The dialog lists the
model chain and any models skipped for this session, and its Backup model row saves
`experimental.advisor.fallback`.
