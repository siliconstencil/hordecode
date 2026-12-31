# Hordecode Configuration Reference

## File locations & precedence

Config is JSON or JSONC. Hordecode discovers it by walking up from the cwd to the worktree root, then falls back to global.

- Project: `.hordecode/hordecode.json` or `.hordecode/hordecode.jsonc`
- Global: `~/.config/hordecode/hordecode.json` (XDG config dir)
- Extra config dirs are also searched via `$HORDECODE_CONFIG_DIR`.

Project config merges **over** global. Always include `"$schema": "https://hordecode.com/config.json"` for validation.

## On-disk data layout

Base directories resolve from `HORDECODE_HOME` if set (must be absolute → `<home>/{data,cache,config,state}`), otherwise from XDG:

| Kind | Default location | Holds |
|------|------------------|-------|
| data | `~/.local/share/hordecode/` | memory, logs, `builtin_skills/<version>/`, bin |
| config | `~/.config/hordecode/` | global `hordecode.json` |
| cache | `~/.cache/hordecode/` | caches, downloaded bins |
| state | `~/.local/state/hordecode/` | runtime state |

Memory files live under `~/.local/share/hordecode/memory/`:
- `projects/global/MEMORY.md` — project memory
- `sessions/<id>/checkpoint.md`, `notes.md`, `tasks/<id>/progress.md`
- `global/MEMORY.md` — cross-project user preferences

## Environment variables & flags

- `HORDECODE_HOME` — override all base dirs (absolute path).
- `HORDECODE_CONFIG_DIR` — extra config directory to search.
- `HORDECODE_PURE` — run without external plugins (same as `Hordecode --pure`). Does **not** change models or Claude Code inheritance.
- Claude Code files: Hordecode also reads `~/.claude/CLAUDE.md` (when you have no global `AGENTS.md` of your own), a project `CLAUDE.md` and
  the skills, commands and MCP servers of Claude Code. `HORDECODE_DISABLE_CLAUDE_CODE=1` turns all of it off;
  `HORDECODE_DISABLE_CLAUDE_CODE_PROMPT=1` only the `CLAUDE.md` files.
- `HORDECODE_CORE_ONLY` — pure-Hordecode mode: don't inherit Claude Code settings (CLAUDE.md, `~/.claude/skills`), don't read provider API keys from env.
- `HORDECODE_DISABLE_LOG_ROTATION` — keep a single growing log file instead of rotating.
- `HORDECODE_TEXT_TOOL_CALL_RETRY_LIMIT` — retries when a model emits a tool call as prose markup instead of a structured call (default 2).
- `HORDECODE_EXPERIMENTAL_CRON` — scheduled prompts (cron/loop); **on by default**. `HORDECODE_DISABLE_CRON` kills it at runtime.
- `HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC` — shape-based compaction of bash output to save tokens; off by default.
- `HORDECODE_DISABLE_BUILTIN_SKILLS`, `_EXTERNAL_SKILLS`, `_CLAUDE_CODE_SKILLS`, `_PROJECT_CONFIG` — feature toggles.

## Top-level config keys

All optional.

### Models & providers
| Key | Purpose |
|-----|---------|
| `model` | Primary model, `provider/model` (e.g. `anthropic/claude-2`) |
| `small_model` | **Legacy / not recommended** — carried over from OpenCode for back-compat. Prefer configuring the `lite` group instead. If set, its literal `provider/model` still wins for cheap tasks (title generation, etc.); if unset, cheap tasks route through the `lite` group |
| `model_groups` | Named capability tiers usable anywhere a model string is accepted — see [Model groups](#model-groups) |
| `provider` | Custom provider configs & model overrides |
| `enabled_providers` / `disabled_providers` | Allowlist / blocklist providers |

### Model groups

`model_groups` lets you define named capability tiers and reference them by name (e.g. `"ultra"`) anywhere a `provider/model` string is accepted — the `model` key, an agent's model, the `supervisor` subagent `model` argument, and workflow model tiers.

Each group maps a name to either a single default model (string shorthand) or an object with a `default` plus optional member `models`:

```jsonc
{
  "$schema": "https://hordecode.com/config.json",
  "model_groups": {
    // string shorthand: the group IS its default model
    "lite": "anthropic/claude-haiku",
    // object form: a default plus alternates on other providers
    "standard": {
      "default": "anthropic/claude-sonnet",
      "models": ["anthropic/claude-sonnet", "openrouter/anthropic/claude-sonnet"]
    },
    "ultra": "anthropic/claude-opus-4-8"
  },
  "model": "standard"
}
```

**Resolution rules:**
- A ref containing `/` is a literal `provider/model` and is used as-is.
- A ref without `/` is a group name. If configured, Hordecode is **provider-aware**: it prefers a member on the caller's current provider, otherwise falls back to the group's `default`.
- `ultra`, `standard`, `lite` are **built-in tier names**. If you reference one but haven't configured it, it silently falls back to the default model (zero-config never errors).
- Any other unconfigured name errors with fuzzy suggestions of your defined groups.
- Cheap-task (small) model: **configure the `lite` group** — that is the recommended path. The legacy `small_model` literal, if set, still takes precedence for back-compat, but is not recommended for new configs.

Use groups when you want one label (`"standard"`) to map to different concrete models per provider, or to swap tiers globally without editing every agent/model reference.

### Agents
| Key | Purpose |
|-----|---------|
| `default_agent` | Primary agent when none specified (default `build`; an unknown name is an error) |
| `agent` | Per-agent config: `plan`, `build`, `general`, `explore`, `title`, `summary`, `compaction`, plus custom |
| `username` | Display name in conversations |

Prefer a markdown file (`.hordecode/agent/<name>.md`, body = system prompt) for defining a custom agent/mode — see the "Custom agents & modes" section in @guide.md. Use the `agent` config key for short, inline per-agent overrides.

### Tools, skills, MCP, extensions
| Key | Purpose |
|-----|---------|
| `skills` | `paths[]` extra skill folders + `urls[]` remote skill indexes |
| `mcp` | MCP servers: `local` (command/env) or `remote` (url/headers/oauth); per-server `timeout` in ms (a bare number sets `idle`) or `{startup,catalog,idle,execution}` (defaults 30000/30000/60000/3600000 ms); `{ "enabled": false }` disables one |
| `tools` | Record of tool-id → boolean enable/disable |
| `tool.invocation_style` | `json` (default) or `shell`; `tool.invocation_style_by_tool` for per-tool override |
| `command` | Custom slash commands |
| `plugin` | Plugin specs |
| `formatter`, `lsp` | Formatter & language-server config |
| `instructions` | Extra instruction files/globs to include |
| `permission` | Permission rules incl. `external_directory` allowlist |

### Context management
| Key | Purpose |
|-----|---------|
| `compaction.auto` | Auto-compact when context full (default true) |
| `compaction.prune` | Prune old tool outputs (default true) |
| `compaction.tail_turns` | Recent user turns kept verbatim (default 2) |
| `compaction.preserve_recent_tokens` | Max recent tokens kept verbatim |
| `compaction.reserved` | Token buffer to avoid overflow |
| `compaction.timeoutMs` | Wall-time cap across all compaction attempts (default 600000 ms / 10 min; boundary restored with notice on expiry) |
| `checkpoint.thresholds` | Context-fill triggers, e.g. `["40%","60%","80%"]`; strings may be percentages, tokens (`"100K"`) or mixed |
| `checkpoint.reserved` | Token buffer for checkpoint ops (default 13000) |
| `checkpoint.fork` | Fork parent prefix into writer session for cache reuse (default false) |
| `checkpoint.push_caps.*` | Per-section token caps for rebuild context (tasks_ledger, focus_task, checkpoint, memory, notes, global, recent_user, …) |
| `checkpoint.task_archive_days` | Days before done/abandoned tasks filtered out (default 7) |
| `checkpoint.memory_search_score_floor` | BM25 relative floor for memory search (default 0.15) |
| `memory.cc_index` | Index Claude Code memory under scope `cc` (default false; see privacy note in schema) |
| `history` | Conversation-history FTS index config |

Root, non-system sessions also checkpoint on idle once they have at least 3 user turns or 2 tool calls,
after a 30 s debounce, in addition to the context-fill thresholds.

### Autonomous / self-improvement
| Key | Purpose |
|-----|---------|
| `dream.auto` / `dream.interval_days` | Auto memory consolidation at root-session end (default false / 7 days; also `session_interval` 5, `token_cap` 200000, `wall_time_ms` 900000) |
| `distill.auto` / `distill.interval_days` | Auto workflow packaging at root-session end (default false / 30 days; also `session_interval` 10, `token_cap` 200000, `wall_time_ms` 900000) |
| `harness` | Harness mode config (`docs` dir default `docs/harness`, `docs_absolute`, `triage` default false: a mechanical edit (typo, version bump, unused import, comment) skips brainstorm/plan/tdd; anything else keeps the full pipeline) |
| `workflow.maxConcurrentAgents` | Process-wide subagent concurrency ceiling (default min(16, 2×cores)) |
| `workflow.maxDepth` | Max workflow nesting depth (default 8) |

### Experimental
| Key | Purpose |
|-----|---------|
| `experimental.maxMode` | `max` agent runs N parallel reasoning candidates, judge picks winner (`candidates`, default 5) |
| `experimental.batch_tool` | Enable the batch tool |
| `experimental.predict_next_prompt` | Inline ghost-text next-prompt prediction (default on) |
| `experimental.continue_loop_on_deny` | Keep looping when a tool call is denied |
| `experimental.primary_tools` | Tools restricted to primary agents |
| `experimental.mcp_timeout` | Legacy global MCP timeout (ms), mapped to `catalog` and `execution`; prefer per-server `timeout` |

### Misc
| Key | Purpose |
|-----|---------|
| `autoupdate` | `true` / `false` / `"notify"` |
| `share` | `"manual"` / `"auto"` / `"disabled"` |
| `snapshot` | Filesystem snapshot tracking for undo/redo (default true) |
| `logLevel` | Log verbosity |
| `server` | Config for `Hordecode serve` |
| `enterprise.url` | Enterprise endpoint |

## Example: common tweaks

```jsonc
{
  "$schema": "https://hordecode.com/config.json",
  "model": "anthropic/claude-opus-4-8",
  "model_groups": { "lite": "anthropic/claude-haiku" },
  "dream": { "auto": true, "interval_days": 3 },
  "compaction": { "tail_turns": 3 },
  "permission": { "external_directory": { "/tmp/**": "allow" } },
  "mcp": {
    "my-server": { "type": "local", "command": ["node", "server.js"] }
  }
}
```
