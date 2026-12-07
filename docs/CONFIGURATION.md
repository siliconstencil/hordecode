# Configuration notes

Settings that change how Hordecode prices, caches and asks. Config files are `hordecode.jsonc` or
`hordecode.json` (`opencode.json` also works) in the project or in the global config directory.
Hordecode reads its configuration when a project starts and keeps it for that session of the
project: after editing a file, restart Hordecode or reopen the project.

## Settings added or changed in 0.1.7

These keys are new or changed in 0.1.7. A key that is not set uses the default shown, which is the
value the loader applies.

| Key | Default | Effect |
| --- | --- | --- |
| `subagent_depth` | `3` | Deepest subagent nesting (main agent, coordinating supervisor, workers, helpers). Values above 8 are capped at 8; `1` stops subagents from launching subagents. |
| `tool.read.reuse` | `true` | Reuse an earlier read of an unchanged file in the same session (same path, offset, limit, mtime and size) instead of returning its content again, while the earlier output is still visible. |
| `skill.list_description_max` | unset | Cut each skill description in the model-facing list to at most this many characters, counting the ellipsis, at a word boundary. Limits below 4 keep the first characters without a marker. Unset leaves descriptions untouched. |
| `checkpoint.model` | parent model | Model for the checkpoint writer, `provider/model`. A malformed or unavailable value logs a warning and falls back to the parent session's selected model. |
| `supervisor.max_subagents` | `8` | Subagents the supervisor tool runs at once in one session tree. Values above 16 are capped at 16. Workflow agents use `workflow.maxConcurrentAgents`. |
| `experimental.uncommitted_hint.enabled` | `false` | Inject a commit reminder at the end of a dirty explicit user turn. Only user-source main turns inject. |
| `compaction.prune` | `true` | Prune old tool outputs. When the key is absent the loader now applies `true`, and the v1 and v2 loaders agree. |
| `db.upkeep` | `true` | Autonomous database upkeep: delete superseded event snapshots in bounded batches when every session is idle. |
| `db.idle_minutes` | `10` | Minutes without a session update before autonomous upkeep may run. |
| `db.batch_size` | `5000` | Rows deleted per upkeep transaction. |
| `db.cycle_budget_ms` | `60000` | Wall-clock budget for one upkeep cycle's delete batches. |
| `db.min_size_mb` | `128` | Skip upkeep until the main database file reaches this size. |
| `db.vacuum` | `"manual"` | `manual` runs VACUUM only through `horde db vacuum`; `auto` lets an idle upkeep cycle VACUUM when free pages reach 25% and free disk is at least 2x the file. `auto_vacuum` is never changed. |
| `dream.session_interval` | `5` | Root sessions created in the project since the last automatic dream before another may run. |
| `dream.token_cap` | `200000` | Maximum input+output tokens for one automatic dream run. |
| `dream.wall_time_ms` | `900000` | Maximum wall time for one automatic dream run (15 minutes). |
| `distill.session_interval` | `10` | Root sessions created in the project since the last automatic distill. |
| `distill.token_cap` | `200000` | Maximum input+output tokens for one automatic distill run. |
| `distill.wall_time_ms` | `900000` | Maximum wall time for one automatic distill run (15 minutes). |
| `peer.enabled` | `false` | Same-machine peer-db/1 channel between Hordecode instances that share one data home. |
| `peer.accept` | `"off"` | Who may deliver a peer message: `off`, `same-directory`, or `allowlist`. |
| `peer.allowlist` | `[]` | Absolute directories admitted when `peer.accept` is `allowlist`. Relative entries are ignored. |

A skill can also opt out of model use with `disable-model-invocation: true` in its frontmatter: the
skill stays out of the model-facing list and skill search, the skill tool refuses it, and the user
can still invoke it.

### Environment flags added in 0.1.7

| Variable | Default | Effect |
| --- | --- | --- |
| `HORDECODE_DISABLE_HARNESS_SKILLS` | off | Skip the harness skill bundle entirely, so no `harness:*` skill is extracted or discovered. Falls back to `OPENCODE_DISABLE_HARNESS_SKILLS`. |
| `HORDECODE_DB_UPKEEP` | on | `0` turns autonomous database upkeep off for the process, on top of `db.upkeep`. Falls back to `OPENCODE_DB_UPKEEP`. |
| `HORDECODE_MCP_TOOL_SEARCH` | `always` | MCP tool search mode: `true`/`1` (always), `auto` (defer once MCP schemas exceed 10% of the context window), `auto:N` (N percent), or `false`/`0` (never). Falls back to `OPENCODE_MCP_TOOL_SEARCH`. |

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
hidden; if it is missing or invalid the session starts on `build`. The terminal UI honors it at
startup, and an agent you pick during a session wins over it.

```json
{ "default_agent": "plan" }
```

## Auto-approve is remembered per project

The auto-approve toggle (command palette: "Enable auto-approve permissions") is saved for the
project directory you are working in. When you reopen the project, auto-approve is switched on
again and a short notice says "Auto-approve restored for this project". Turning it off removes the
saved choice. Launching with `--auto` always starts in auto-approve for that run. Permission rules
that deny a tool, and confirmations that always require a person (such as deleting files outside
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
| `workflow_tool` | `HORDECODE_EXPERIMENTAL_WORKFLOW_TOOL` | on | Workflow commands |
| `cron` | `HORDECODE_EXPERIMENTAL_CRON` | on | Cron commands |
| `permission_audit` | `HORDECODE_PERMISSION_AUDIT` | off | The permission audit log |
| `sandbox` | `HORDECODE_SANDBOX` | off | The shell sandbox on Linux (`true` sets `auto`) |
| `hashline` | `HORDECODE_HASHLINE` | off | The `hashline_read` and `hashline_edit` tools |

`workflow_tool` and `cron` stay on unless they are set to `false`. The other switches are on only when
set to `true`. An environment variable that is set wins over the config value. `HORDECODE_SANDBOX=required`
is set in the environment only. `HORDECODE_EXPERIMENTAL=true` also turns on `workspaces` and
`orchestrator`.

The switches are read once at startup, so restart Hordecode after you change one. The **Hordecode
features** command (Ctrl+P, then System) edits these switches and the `memory.embedding` setting, and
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
call as a reminder, and the cost of the advisor call is added to that step. The advisor runs in primary sessions
only and cannot change files. Each review appears in the conversation as an **Advisor** row with its notes, or
"reviewed this step, no notes"; when the advisor model is unavailable, or the call fails or takes longer than 60
seconds, the row says "review failed" with the reason and the agent continues without notes. The row is shown to
you only; the agent sees the notes once, in that step. While the advisor is on, the prompt footer shows
`advisor`.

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
The model, sensitivity and notes choices are saved to the global config.
