# Hordecode Permissions Reference

Permissions gate what the agent may do without asking. Configure them under the top-level `permission` key.

## Actions

Every rule resolves to one of three actions:

| Action | Meaning |
|--------|---------|
| `allow` | Run without prompting |
| `ask` | Prompt the user for confirmation (default for risky ops) |
| `deny` | Block entirely |

## Two shapes

A permission rule is **either** a single action string, **or** a glob-keyed map of action strings (for tools whose argument is a path or command):

```jsonc
{
  "permission": {
    // whole-tool action
    "webfetch": "allow",
    // glob-keyed: match on the tool's path/command argument.
    // Later rules win, so put the catch-all FIRST and specifics after it.
    "bash": {
      "*": "ask",
      "git *": "allow",
      "rm -rf *": "deny"
    }
  }
}
```

A bare string at the top level (`"permission": "allow"`) becomes `{ "*": action }` — a blanket default for everything.

## Configurable tools

Path/command-keyed (accept the glob-map form): `read`, `edit`, `glob`, `grep`, `list`, `bash`, `task`, `supervisor`, `external_directory`, `lsp`, `skill`.

Simple action-only: `question`, `webfetch`, `websearch`, `doom_loop`.

Unknown keys fall through to a catch-all record, so future/custom tools can be named too.

## Common recipes

Auto-allow read-only git and block destructive shell:
```jsonc
{ "permission": { "bash": { "git status": "allow", "git log *": "allow", "git diff *": "allow", "rm -rf *": "deny" } } }
```

Allow the system temp dir (opt-in; has known risks — temp is world-writable):
```jsonc
{ "permission": { "external_directory": { "/tmp/**": "allow" } } }
```

Ask before every file edit:
```jsonc
{ "permission": { "edit": "ask" } }
```

## Recipe: a critical project

For a repository where a wrong command is expensive (production, customer data). Put this in the project's `hordecode.json`, or in
your user config to have it everywhere:
```jsonc
{
  "permission": {
    "*": "ask",
    "read": "allow", "grep": "allow", "glob": "allow", "list": "allow",
    "bash": {
      "*": "ask",
      "git status*": "allow", "git diff*": "allow", "git log*": "allow",
      "git push*": "deny", "rm -rf *": "deny", "sudo *": "deny"
    },
    "webfetch": "ask",
    "external_directory": "deny"
  },
  "experimental": { "switches": { "permission_audit": true } }
}
```
- In a project file the `ask` and `deny` lines always work; the `allow` lines and the audit switch work only after you trust the
  project (answer the trust question, or start once with `--trust`). In your user config everything works at once.
- Choose the `careful` guardrail profile (palette, Agent); it is remembered for the project.
- On Linux start with `HORDECODE_SANDBOX=required horde`: shell commands run in the sandbox or not at all.
- Do not combine it with `--auto`, `--never-ask` or `--dangerously-skip-permissions`.
- `horde debug audit-verify` checks the decision log afterwards.
- Shell rules and the delete question also look inside `bash -c`, `eval`, a here-document or `echo ... | sh`, `find -exec`, and a command held in a
  variable set on the same line. They cannot see what a script file, `$(...)` or an environment variable will run.
- Pattern rules reduce accidents; they are not a wall against a program that itself does harm. Use the sandbox, a separate
  account or a container for that.

For a throwaway project the opposite is fine: keep the defaults, or start with `--auto`.

## Skipping permission prompts

For trusted, disposable environments (containers, sandboxes, CI) you can auto-approve everything the agent does.

| Surface | How |
|---------|-----|
| TUI (`hordecode`) | `hordecode --dangerously-skip-permissions` |
| Headless (`hordecode run`) | `hordecode run --dangerously-skip-permissions "<prompt>"` |
| Any surface (env) | `HORDECODE_PERMISSION='"allow"'` or `HORDECODE_DANGEROUSLY_SKIP_PERMISSIONS=1` |

Semantics: an **allow-all base is injected UNDER your config**, so a tool with *no* rule auto-approves. Because the injected `*: allow` sits before your rules and the last matching rule wins, **any explicit rule you wrote still takes precedence** — a `deny` blocks, and a leftover `ask` will still prompt. Two consequences worth knowing:

- A top-level catch-all like `"permission": { "*": "ask" }` makes the TUI/env form a no-op (your `*: ask` outranks the injected `*: allow`). Remove it, or use `hordecode run --dangerously-skip-permissions`, which auto-replies at the event layer and overrides `ask` too.
- A tool disabled via the `tools` key (`"tools": { "websearch": false }`) is re-enabled by allow-all, since that toggle is weaker than a real `permission` rule. Use `permission: { websearch: "deny" }` if you need it to stay off.

In the TUI the flag is gated by a one-time red confirmation on startup (you must explicitly accept the risk); the prompt is skipped when there is no TTY, so in CI / piped-stdin the dangerous mode activates with no confirmation. This is dangerous — a malicious prompt, file, or plugin can then run arbitrary commands without confirmation. Only use it where you fully trust the workspace.

## Taking back "Allow always"

"Allow always" is kept in memory for the current folder until Hordecode is restarted; it is never written to a file.

- `/approvals` lists what is allowed that way. Enter on a row withdraws it, "Withdraw all" withdraws everything. Hordecode asks
  again from the next request on. Work that was already done is not undone.
- `/reload` reads the settings again, rebuilds tools and MCP connections and clears all such approvals. It waits for running
  sessions and keeps the screen and the conversation. A new Hordecode version still needs a restart.

## Notes

- Rules are evaluated in your original insertion order and **the last matching rule wins**. Put the `*` catch-all **first** and more specific patterns after it — a `*` placed last would shadow everything above it (e.g. a trailing `"*": "ask"` makes preceding `allow`/`deny` rules dead code).
- `external_directory` governs reads/writes outside the project working directory — by default these prompt, so Hordecode never silently widens scope.
- Permissions cannot be modified by custom tools/hooks — they are the one system the self-extension surface can't override.
