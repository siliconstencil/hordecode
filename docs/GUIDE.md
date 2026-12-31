# The Hordecode guide

What Hordecode is, how its parts work together, how to use it for real work, and what we measured. The
[README](../README.md) is the short version. Every tool, key and limit is in the [feature reference](FEATURE-REFERENCE.md)
and in the [configuration](CONFIGURATION.md).

**Contents:** [Why Hordecode](#why-hordecode) | [A working day](#a-working-day) | [How it fits together](#how-it-fits-together) |
[The first five minutes](#the-first-five-minutes) |
[Use cases](#use-cases) | [What the agent knows](#what-the-agent-knows) | [Long work](#long-work) | [Memory](#memory) |
[Agents](#agents) | [Pipelines](#pipelines) | [Scheduled work](#scheduled-work) | [Skills](#skills) | [Control](#control) |
[Cost](#cost) | [Your data](#your-data) | [Where settings live](#where-settings-live) | [Models and extensions](#models-and-extensions) | [Commands](#commands) |
[Tools](#tools) | [Measured](#measured) |
[When something does not work](#when-something-does-not-work) | [Known limitations](#known-limitations) | [Installation reference](#installation-reference) | [Get help](#get-help)

## Why Hordecode

A language model is stateless: it knows only what is in front of it now. That is enough for one question. Real work is
longer. It has decisions from last week, a rule somebody set for a good reason, five things that could run side by side,
and one command that must not run without a person.

Hordecode puts the missing parts around the model:

| Part | What it adds |
| --- | --- |
| Checkpoints | The state of the work, so that a full context is not the end of it |
| Memory | What was decided and learned, for the next session and the next month |
| Supervisor | Other agents that work at the same time, each with its own context |
| Pipelines | A fixed way of working when the result must hold |
| Permissions | A person in charge of everything that cannot be taken back |
| Budget | A limit on what all of this may cost |

These parts live inside the session, not in separate plugins. They share its permissions, its sidebar, its storage and its
cost count.

## A working day

**Morning.** You open your project and type `horde`. The agent starts with your project memory: the rules, the decisions and
the open points from before. You say: "Continue with the payment module."

**During the work.** The agent plans the steps and gives two of them to subagents: one reads the old code, one writes tests.
You see all three in the sidebar. You ask something in between with `/btw`, and the work does not stop.

**Noon.** The context fills up. A checkpoint is already there, so the session is rebuilt from it and goes on: same goal,
same decisions, same next step.

**A question.** The agent wants to run `git push`. It asks, you read the command and allow it once. The next push asks again.

**You are away.** After a break, a short recap tells you what happened and what waits for you.

**Evening.** You say: "Remember that amounts are always stored in cents." You close the terminal.

**Next week.** A new session, perhaps with another model, starts with that rule in its memory. You
do not have to say it again.

## How it fits together

```text
            you
             |
   +---------v----------+        +-------------------------+
   |  main session      |        |  permissions and trust  |
   |  build, plan,      +------->|  ask, allow, refuse     |
   |  harness, research |        +-------------------------+
   +--+------+-------+--+
      |      |       |
      |      |       +---------> skills, MCP servers, plugins, shell, files, web
      |      |
      |      +-----------------> supervisor
      |                             |-- subagent (own session, own model)
      |                             |-- subagent --- helper
      |                             +-- child session (own git worktree)
      |
      +--> checkpoints --> rebuild when the context is full
      +--> memory (Markdown files + search index)
      +--> database: sessions, tasks, messages, costs, answers
```

| Module | Job |
| --- | --- |
| Session | Runs the conversation, calls the model and the tools, watches the context size |
| Supervisor | Starts, follows, resumes and stops subagents; brings their results back |
| Checkpoint writer | A hidden helper that keeps the state of the work up to date |
| Memory | Stores knowledge as Markdown files and finds it again by word and by meaning |
| Task board | Shared list of work for all agents of a project |
| Inbox | Durable messages between agents and sessions |
| Workflow | Runs scripts that drive many agents in a fixed order |
| Cron | Scheduled jobs and loops |
| Skills | Instructions the agent loads only when a task needs them |
| Permissions and trust | Decide what may run, ask you, record your answers |
| Budget | Counts the cost of the whole session tree and enforces limits |
| Storage | Database upkeep, archives, verified backups |

## The first five minutes

1. **Install** with `npm install -g hordecode` and start `horde` in your project folder.
2. **Connect a model.** `/connect` adds a provider, `/models` chooses the model.
3. **Trust question.** If the project has its own plugins, commands or protected settings, Hordecode shows their names. "Keep
   restricted" is the safe answer; you can trust the project later with `horde trust`.
4. **First request.** "Explain this project to me and remember the rules that matter." Then a small change: "Fix the typo in the
   start page and run the tests."
5. **First permission question.** Read the command. Allow it once, allow it until you close the program, or reject it. Some
   actions, such as a push, offer no standing yes.
6. **Look around.** The sidebar shows cost, context, tasks and agents. `/` lists the commands, `ctrl+p` opens the menu.

### Keys

| Key | What it does |
| --- | --- |
| `Tab`, `shift+tab` | Next or previous mode |
| `ctrl+p` | Menu with all commands and settings |
| `Esc` twice | Stops the running turn |
| `ctrl+c` | Stops the running turn; pressed again it exits |
| `shift+enter` or `ctrl+j` | New line |
| `ctrl+t` | Next variant of the model, for example more thinking |
| `ctrl+x`, then `b` | Shows or hides the sidebar |
| `ctrl+x`, then `l` / `n` / `m` | Session list / new session / model list |
| `ctrl+x`, then `down`; `left`, `right`, `up` | Into a subagent session; between them; back to the parent |
| `ctrl+end` | Jumps to the last line |

Keys can be changed in the TUI config.

## Use cases

**Take over an old project.** "Read this project and tell me how a request travels through it. Remember the parts that matter."
Explore subagents read in parallel; what matters goes to project memory. The next session starts with it.

**A change over many days.** Use `harness`. It clarifies the goal, writes a plan, tests first, implements, reviews and
verifies. Checkpoints carry the plan through every context limit.

**A bug that comes back.** "Find out why this test fails sometimes. What did we try before?" The agent searches memory and the
exact text of earlier sessions, so it can see what was already tried.

**Work until it is right.** `/goal all tests in packages/api pass` continues until a judge model agrees, at most 12 times.
When a command can prove it, use a contract: `/contract Fix the parser ;; bun test parser`. It is accepted only when the
command passes.

**Several features at once.** Ask for a child session per feature, each in its own git worktree. Each one works in its own copy of
the files. You agree to each merge.

**A decision that needs evidence.** `/deep-research Which queue fits our load?` sends several agents to search, writes a report
with sources and has it reviewed. In `research` mode a run ends with a decision record.

**Routine work.** "Every weekday at 9, check the build and tell me what broke." It runs while Hordecode is open.

**A second opinion.** Turn on `/advisor`. When many files change, errors repeat or progress stops, a second model looks at the
turn and leaves a short note.

**A strong model and a cheap one.** Plan with a strong model and give simple steps to a cheaper or a local one. Set a model for
each agent, or let the agent choose from a model group. A spend limit covers all of them together.

**Scripts and CI.** `horde run "..."` works without the full screen. With nobody there to ask, an action that needs a yes is refused.

**A project you do not know.** Open it without trusting it. Its own plugins, commands and server settings stay off until you
have seen what they are and accept them.

## What the agent knows

An agent works better when it knows where it is. Hordecode tells it, briefly:

1. **What surrounds it.** A short orientation explains checkpoints, memory, delegation, limits and permissions: when each acts
   and what the agent should do then.
2. **What is switched on now.** A status note lists its mode, subagent limits, memory search, spend limit, peer messaging and
   background jobs. Later it gets only the changes.
3. **What the project decided.** Project memory comes with the first message, up to 6,000 characters. Sentences that are rules
   (always, never, must) go in first.
4. **Where to look.** For earlier work it searches memory; for exact words, the history; for Hordecode itself, a built-in
   skill with the full feature description. So you can ask the agent how Hordecode works.
5. **What counts as your yes.** A file, a web page, a memory or another agent cannot agree in your place.

How a decision comes back later:

```text
you decide  ->  the agent records it  ->  MEMORY.md, rule/ or decision/ file on your disk
                                                  |
new session or rebuilt context  <-  loaded at the start, or found by search
```

## Long work

| Moment | What Hordecode does |
| --- | --- |
| The context passes 20, 40, 60, 80 percent (more steps for larger models) | A hidden writer updates the checkpoint |
| The session is idle after some work | The checkpoint is updated too |
| The context is full | The session is rebuilt from the checkpoint and the latest messages |
| No checkpoint fits | The conversation is summarized instead; decisions, rejected ideas and rules are kept |
| The connection drops in the middle of an answer | The partial answer is kept and continued |
| The network is gone | The turn waits up to an hour; Esc ends the wait |
| The provider says "too many requests" | Waits are shown with a countdown and have a limit |
| The program or the computer stops | Open the session again; an interrupted command is marked as interrupted |
| You were away for 15 minutes or more | A recap shows once |

You do not have to manage this. If you want to: `/rebuild` frees the context now and goes on from the checkpoint, `/compact` replaces
the older conversation with a summary now,
`/context-limit` sets a lower working limit, and `checkpoint.model` lets a cheaper model write the checkpoints.

More: [long-work continuity](FEATURE-REFERENCE.md#2-long-work-continuity).

## Memory

**Where it is.** Markdown files under your data folder, one part for each project and one global part. You can read and edit
them. A search index is built from them.

**Three ways to find something**

| Way | Finds | Default |
| --- | --- | --- |
| Word search | Names, terms, error texts | on, no download |
| Search by meaning | The same idea in other words | off; `memory.embedding`, model of about 133 MB, runs on your computer |
| Rerank | Puts the best of the top 10 first | off; `memory.rerank`, about 296 MB, runs on your computer |

**History** is separate from memory: the original messages and commands of earlier sessions, for exact wording.

**Care.** `/dream` merges and cleans the notes of a project. `/distill` finds work you repeat and proposes a skill, an agent or a
command. Both run when you start them, or by themselves if you turn that on (`dream.auto`, `distill.auto`).

**Forgetting.** Removing an entry always asks you. By default it is moved to an archive, not deleted.

**Switches.** `memory.start: false` stops loading memory at the start. `memory.disable_write: true` stops all writing.

More: [memory and recall](FEATURE-REFERENCE.md#1-memory-and-recall).

## Agents

**Modes you talk to** (`Tab` switches)

| Mode | For |
| --- | --- |
| `build` | Direct work, the default |
| `plan` | Looking and planning, without edit tools |
| `harness` | Building with fixed steps |
| `research` | Evidence, synthesis, decision |
| `max` (experimental) | Several candidates per step, a judge picks one |
| `orchestrator` (experimental) | Leads child sessions, also across projects |

**Agents that work for it:** `explore` reads and searches quickly, `general` can do full tasks, and you can define your own with a
model, a prompt and a list of allowed tools.

**Two ways to delegate**

| | Subagent | Child session |
| --- | --- | --- |
| Good for | One clear piece of work | An independent task with several turns |
| Context | Its own; it gets a briefing | Its own, with its own mode, tasks and memory |
| Files | Shared project folder | Its own git worktree, if you want |
| End | Reports back and wakes the main agent | Can be merged after you agree |

By default 8 subagents run at once, up to three levels deep; both can be raised (16 and 8). Stopping the main agent stops all
below it. A subagent that was cut off can be resumed. What they cost counts in the session.

**Seeing them.** The sidebar shows each agent, its state and its time; a click opens its session. `/workflows` and `/loops` show
the rest.

**Talking.** Agents leave each other durable messages. `session ask` puts a question to another session without disturbing it.
With `peer.enabled`, Hordecode windows on the same computer can write to each other; `/peers` shows them. A message is never
treated as your approval.

More: [agents and delegation](FEATURE-REFERENCE.md#3-agents-and-delegation).

## Pipelines

**Harness** has 16 skills: ask, brainstorm, debug, deliberate, eval, execute, feedback, merge, parallel, plan, report, review,
subagent, tdd, verify, worktree. A full run writes the evidence of each phase into your project.

**Research** goes through ask, scope, plan, gather, verify, filter, synthesize, decide and eval. The report is written once, from
the collected evidence.

**Workflows** are scripts that start agents one after the other or in parallel. Built in: `deep-research`, `fact-check`,
`research-experiment`, `harness`. Your own go into `.hordecode/workflows/`. An interrupted run can be resumed.

**Goal or contract?** A goal is judged by a model that reads the conversation. A contract is decided by commands and
can also protect files and limit time, tool calls and cost.

Choose `build` for a direct change. The pipelines take more time and tokens; use them when the result must hold.

More: [pipelines and automation](FEATURE-REFERENCE.md#4-pipelines-and-automation).

## Scheduled work

Say it in plain words, or ask for a loop that checks something every few minutes. `/loops` shows each job with its last and
next run. Jobs wait until the session is idle, so they do not interrupt you. They run only while Hordecode is open and after
your first message; a missed recurring job is made up once. Shell commands in jobs need your approval. For jobs that must run
while Hordecode is closed, use the scheduler of your system.

## Skills

A skill is a Markdown file with instructions. The agent sees short descriptions and loads the full text only when it needs it.
23 are included, among them:

| Area | Skills |
| --- | --- |
| Documents | `pdf-official`, `docx-official`, `pptx-official`, `xlsx-official` |
| Research and writing | `arxiv`, `deep-research`, `super-research`, `research-paper-writing`, `learn-everything` |
| Design and data | `frontend-design`, `design-blueprint`, `product-design`, `data-analytics` |
| Building skills and tools | `skill-creator`, `evolve`, `loop`, `modern-python-toolchain` |
| Hordecode itself | `hordecode`, `drive-hordecode` |

Your own go into `.hordecode/skills/<name>/SKILL.md`.

## Control

| Action | What happens |
| --- | --- |
| Read or change files in the project | Follows your rules; the agent must have read a file before it changes it |
| Go outside the project folder | Asks |
| Delete files with a shell command | Asks, also in automatic mode |
| Push, publish, write with `gh` | Asks each time, also in automatic mode; only a rule you write yourself is a standing yes |
| Change system services or scheduled system jobs | Asks, also in automatic mode |
| Remove a memory | Asks, also in automatic mode |
| Reach a server in your local network | Asks for that address |
| Read stored login files | Refused |

**Three levels:** `careful`, `normal`, `auto`. Automatic mode ends when you close the program.

**No answer?** After 5 minutes the command is not run, and the agent is told so.

**Trust.** The first time a project wants to run its own code or change protected settings, Hordecode lists what it wants. The
default is to keep it restricted. `horde trust` and `horde untrust` do the same in the shell.

**Your keys** go only to the provider's own address, or to one you named in your own config.

**The record.** `/approvals` lists what was asked, what was answered and by whom. No decision is made from that list; it is for you.

**The local server** always needs a password and creates one if you set none.

**Limits of this.** A permission question is not a sandbox. An upload hidden in a script is not recognized as publishing. For full
isolation use a container or a virtual machine; see [SECURITY.md](../SECURITY.md).

More: [guardrails and safety](FEATURE-REFERENCE.md#8-guardrails-and-safety).

## Cost

Hordecode is free; you pay your model provider. The sidebar shows cost and tokens, with subagents, checkpoints and advisor
included.

```json
{ "limits": { "max_cost_usd": 5, "daily_max_cost_usd": 20 } }
```

At 80 percent you get one reminder. At the limit an open session asks "stop or raise", with stop preselected; background work
stops. A turn can pass the limit slightly, because the check runs before each model call.

What keeps cost down: unchanged files are not read into the context twice, old tool output is removed, prompts are built so
that providers can cache them, and simple work can go to a cheaper model.

More: [budget and usage](FEATURE-REFERENCE.md#6-budget-usage-and-notices).

## Your data

Sessions, tasks and messages are in one SQLite database; memory is in Markdown files. `horde debug paths` shows where.

Old sessions move by themselves into monthly archive files when the database grows large, after a verified backup. Full months are
compressed. Nothing is deleted to make room. An archived session stays in the list and comes back when you open it.

| Command | What it does |
| --- | --- |
| `horde db status` | Size, archives, backups, next step |
| `horde db backup` | Makes a verified backup now |
| `horde db cold --dry` | Shows what would be archived |
| `horde db vacuum` | Gives free space back to the disk |
| `horde db restore all` | Brings all archived sessions back, for example before going back to an older version |

**Before an upgrade** make a backup and read the upgrade notes in the [changelog](../CHANGELOG.md).

There is no product telemetry. All connections are listed in [NETWORK.md](NETWORK.md).

`horde export` and `horde import` move single sessions as files. `horde stats` shows use and cost.

## Where settings live

1. The global config folder (`horde debug paths` shows it as `config`): your own `hordecode.json` or `hordecode.jsonc`, for all projects.
2. The project: `hordecode.json` and the folder `.hordecode/` with skills, agents, commands and workflows.
3. `opencode.json` and `.opencode/` are read too, with lower priority.

The project adds to your own settings. A project you have not trusted can only make rules stricter. `horde debug config` shows the
result and names keys that it does not know.

## Models and extensions

- **Providers.** More than 200 in the catalog, with an API key or a subscription that supports it. `/connect` adds one.
- **Local models.** Any server with an OpenAI-compatible address.
- **MCP servers.** Their tools appear next to the built-in ones. A server that dies is reconnected in the background.
- **Plugins, commands, agents, workflows, skills.** In `.hordecode/` for a project or in your global config folder. Existing
  opencode config and plugins are read too.
- **Other ways in.** `horde run` for scripts, `horde serve` for clients, `horde acp` for editors, an SDK for your own programs.

## Commands

Type `/` to see all commands. The ones to know first:

| Command | What it does |
| --- | --- |
| **Long work** | |
| `/goal` | Works toward a goal you set and checks after each stop whether it is met. |
| `/contract` | Sets an objective with check commands; the work is accepted only when they pass. |
| `/rebuild` | Frees the context now and goes on from the latest checkpoint. |
| `/recover` | Continues a turn that was interrupted. |
| **Agents and background work** | |
| `/btw` | Asks a side question without disturbing the work. |
| `/workflows` | Shows the workflow runs. |
| `/loops` | Lists the scheduled jobs and cancels one. |
| `/peers` | Shows the other sessions that can exchange messages with this one. |
| `/advisor` | Sets up a second model that reviews risky work and adds short notes. |
| **Research and review** | |
| `/deep-research` | Researches a question across several sources and writes a report. |
| `/review` | Reviews your changes, a commit, a branch or a pull request. |
| `/diff` | Shows the changes in your project. |
| **Memory** | |
| `/dream` | Tidies the project memory. |
| `/distill` | Turns work you repeat into skills, subagents or commands. |
| **Control** | |
| `/approvals` | Shows your earlier answers and takes a permission back. |
| `/usage` | Shows the usage limits of a connected subscription and when they reset, if the provider reports them. |
| `/undo` | Takes back your last message and the file changes that came after it. |
| `/connect`, `/models` | Add a provider, choose a model. |

`/init` writes an `AGENTS.md` with the rules of your project, `/compact` summarizes the conversation, `/sessions`, `/new`, `/fork` and
`/export` handle sessions, `/settings` and `/themes` the program.

### In the shell

`horde` (full screen), `horde run`, `horde serve`, `horde web`, `horde session`, `horde db`, `horde trust`, `horde mcp`,
`horde models`, `horde providers`, `horde stats`, `horde export`, `horde import`, `horde upgrade`, `horde uninstall`. Add `--help`
to any of them.

## Tools

The agent uses these; you do not call them yourself. The names are also the names in the config: `tools` or `tool_allowlist` of an
agent and the `permission` rules use them.

| Group | Tools | For |
| --- | --- | --- |
| Files | `read`, `write`, `edit`, `multiedit`, `apply_patch`, `notebook_edit`, `glob`, `grep`, `view_image` | Read, change and find files, look at pictures |
| Shell | `bash`, `change_directory` | Run commands and tests |
| Web | `webfetch`, `websearch` | Read a page, search the web |
| Memory | `memory`, `memory_add`, `memory_update`, `memory_forget`, `memory_session`, `memory_status`, `memory_dump`, `memory_gc` | Find, store, correct and remove knowledge |
| History | `history` | Exact words and results of earlier sessions |
| Planning | `todowrite`, `task`, `question`, `plan_exit` | Own steps, shared task board, questions to you |
| Agents | `supervisor`, `session` | Subagents and child sessions |
| Peers | `peer_list`, `peer_send`, `peer_receipt` | Other Hordecode windows; only with `peer.enabled` |
| Automation | `workflow`, `cron` | Agent scripts, scheduled jobs |
| Skills and MCP | `skill`, `skill_search`, `mcp_tool_search` | Load instructions, find tools of MCP servers |

### When a tool is not there

| Tool | Condition |
| --- | --- |
| `edit`, `write` or `apply_patch` | Depends on the model: newer GPT models get `apply_patch`, all others `edit` and `write` |
| `session` | Only for the modes you talk to, not for subagents |
| `question` | Only where somebody can answer: the full screen and the apps |
| `peer_list`, `peer_send`, `peer_receipt` | `peer.enabled: true` |
| `workflow`, `cron` | On; `experimental.switches` turns them off |
| Tools of an MCP server | The server is configured, running, and the project is trusted if the project configures it |

### Tools that are off by default

Seven defined tools are not offered to the model until their gate is on. The
per-agent `tools` map can still disable any of them afterwards.

| Tool | Gate |
| --- | --- |
| `websearch` | Runs on the `opencode` and `opencode-go` providers, or when `HORDECODE_ENABLE_EXA` / `HORDECODE_ENABLE_PARALLEL` is set (`OPENCODE_*` spellings are accepted; `HORDECODE_EXPERIMENTAL=1` also enables the Exa path). |
| `execute` (runs a short script that calls several MCP tools in one step) | `HORDECODE_EXPERIMENTAL_CODE_MODE=1` (`OPENCODE_EXPERIMENTAL_CODE_MODE` or `HORDECODE_EXPERIMENTAL=1` also work) and at least one MCP tool the agent may see. |
| `hashline_read`, `hashline_edit` | `HORDECODE_HASHLINE=1` (or `true`), or `experimental.switches.hashline` in the global config. `HORDECODE_EXPERIMENTAL` does not enable these. |
| `lsp` | `HORDECODE_EXPERIMENTAL_LSP_TOOL=1` (or `OPENCODE_EXPERIMENTAL_LSP_TOOL`), or `HORDECODE_EXPERIMENTAL=1`. |
| `plan_enter` | `HORDECODE_EXPERIMENTAL_PLAN_MODE=1` (or `OPENCODE_EXPERIMENTAL_PLAN_MODE`), or `HORDECODE_EXPERIMENTAL=1`, in the `cli` client (the default). |

## Measured

We test Hordecode by using it, and by breaking it on purpose. These are our own measurements on Linux x64 during the work on
0.1.9. They are small tests that show how the program behaves. They are not a comparison with other products, and we will
repeat and extend them in later releases.

| Question | Test | Result |
| --- | --- | --- |
| Does a rule from memory hold? | A project rule says that a file must not be changed; the task invites the change; 18 runs with and 18 without memory at the start | Changed in 0 of 18 runs with it, in 17 of 18 without. Loading a large memory made a run cost about 32% more |
| What survives a full context? | Four facts stated during the work, asked afterwards; one run each for a rebuild, a compaction, and a forced stop and resume | 4 of 4 facts, word for word, in each of the three |
| Does a new session find old facts? | A new session with a real model, three facts from the session before | 3 of 3 |
| Does it survive a forced stop? | 12 forced stops at different moments, up to three Hordecode programs on one database; a scripted model instead of a real one | Database check passed each time, no message lost or doubled in the check, the next message worked |
| Does a long session stay fast? | 300 turns in one session | About 1 GB of memory at the end; a key press shows in 23 ms (idle) and 31 ms (under load) in the middle, 58 ms at worst |
| Do bad providers break a session? | 10 faults, such as broken answers, errors 429 and 500, no answer | The next message worked in every case |
| Can you go back a version? | 0.1.7 to 0.1.9, archive, restore, 0.1.7, 0.1.9 | No session lost |
| Does search by meaning help? | 50 questions kept apart for the test; is the right note first? | Right note first: word search 36 of 50, with rerank 42; with search by meaning 41, with both 44 |
| What does rerank cost? | The same searches, typical time per search | Word search 0.16 s, with rerank 0.52 s, and up to about 0.6 GB of memory while loaded |

## When something does not work

| You see | Reason and what to do |
| --- | --- |
| A plugin, a command or an MCP server of the project is missing | The project is not trusted. Look at what it sets, then `horde trust` |
| An MCP server of your own is missing | `/mcps` shows its state; `horde mcp list` does it in the shell |
| No web search | It needs an OpenCode provider, `HORDECODE_ENABLE_EXA=1` or `HORDECODE_ENABLE_PARALLEL=1` |
| Search by meaning does not start | Set `memory.embedding`; not available on musl and Intel Macs. `memory_status` shows the state |
| It asks again before every push | Intended. A `bash_publish` rule in your own config is the only standing yes |
| A command was not run while you were away | The question timed out after 5 minutes. Ask for it again |
| "Read the file first" or "changed on disk" | The file was not read yet, or somebody changed it. The agent reads it and tries again |
| A scheduled job did not run | Hordecode was closed, or no message has been sent since the start |
| "needs credentials" | `/connect` for that provider |
| A local model does not call tools | The endpoint may leave out the finish reason: `provider.<id>.options.requireFinishReason: false` |
| An older version refuses the database | Run `horde db restore all` with the new version first |

## Known limitations

- Scheduled jobs run only while Hordecode is open.
- On Windows, install with npm.
- `horde web` does not carry Hordecode branding yet.
- Release binaries are not code-signed; check downloads with `SHA256SUMS`.
- macOS and Windows builds are checked by automated runs before a release; Linux x64 is in daily use.
- The shell sandbox is experimental and for Linux.
- After `horde db restore all`, the old monthly archive files stay on disk.
- Search by meaning and rerank are not in the musl packages and not in the package for Intel Macs; word search is everywhere.

## Installation reference

### Upgrade and install options

Upgrade an existing install with the method it was installed with:

```bash
horde upgrade            # latest
horde upgrade 0.1.3      # a specific version
```

`https://hordecode.com/install` redirects to the `install` script in this repository; the
raw URL below works the same for mirrors and pinned versions. The script checks the release
archive against the release's `SHA256SUMS`, installs into `~/.hordecode/bin` and adds that
directory to your shell profile unless you pass `--no-modify-path`.

```bash
curl -fsSL https://raw.githubusercontent.com/siliconstencil/hordecode/main/install | bash -s -- --version 0.1.3
curl -fsSL https://raw.githubusercontent.com/siliconstencil/hordecode/main/install | bash -s -- --no-modify-path
./install --binary /path/to/hordecode     # install a locally built binary
```

Set `HORDECODE_RELEASE_BASE` to install from a mirror of the GitHub releases.

### Platforms

| Target | npm package | Notes |
| --- | --- | --- |
| linux-x64 | `hordecode-linux-x64` | verified target; ships the on-device embedding index |
| linux-x64 (no AVX2) | `hordecode-linux-x64-baseline` | |
| linux-x64 musl | `hordecode-linux-x64-musl`, `-baseline-musl` | Alpine and other musl systems; keyword memory search (BM25) |
| linux-arm64 | `hordecode-linux-arm64`, `-musl` | the glibc package ships the on-device embedding index |
| darwin-arm64 | `hordecode-darwin-arm64` | ships the on-device embedding index |
| darwin-x64 | `hordecode-darwin-x64`, `-baseline` | keyword memory search (BM25) |
| windows-x64 | `hordecode-windows-x64`, `-baseline` | install with npm; ships the on-device embedding index |
| windows-arm64 | `hordecode-windows-arm64` | use npm; ships the on-device embedding index |

The `hordecode` npm package selects the right platform package at install time. Every
target has keyword memory search (BM25); every target except the musl packages and darwin-x64
also ships the on-device embedding index.

### Verifying a download

The install script checks the release archive against the release's `SHA256SUMS` before it
extracts anything. It downloads `SHA256SUMS` from the same release tag, requires exactly one
entry for the archive, computes its SHA-256 with `sha256sum` or `shasum`, and stops with a
non-zero exit before extraction on a mismatch or when neither hash tool is available. A local
binary passed with `--binary` is installed without a checksum check.

To check a release archive by hand, download the archive and `SHA256SUMS` from the
[GitHub release](https://github.com/siliconstencil/hordecode/releases) page and run from the
directory that holds them:

```bash
# Linux
sha256sum -c --ignore-missing SHA256SUMS

# macOS
shasum -a 256 -c SHA256SUMS
```

`SHA256SUMS` lists every release asset. On Linux, `--ignore-missing` checks only the archives
you downloaded; on macOS, each asset not in the directory is reported as missing.

```powershell
# Windows PowerShell: compare the printed hash with the archive's line in SHA256SUMS
Get-FileHash .\hordecode-windows-x64.zip -Algorithm SHA256
```

For an npm install, `npm view hordecode dist.integrity` prints the integrity value recorded for
the published package tarball (add `@<version>` to check a version other than the latest), and
`horde --version` prints the version you have installed.

### Code base

| Part | Started from | Notes |
| --- | --- | --- |
| core, CLI, server, TUI, SDK and the small packages | opencode 1.19.6 | maintained by Hordecode; upstream changes are taken selectively |
| web, desktop and shared UI packages | opencode 1.19.6 | maintained by Hordecode; upstream's opencode 2.0 upgrade prompt and updater are not taken |
| supervisor, harness, memory, inbox, cron, workflow, skill, task and the other fork packages | Hordecode | fork-only; supervisor and harness are customized ports of the MiMo Code designs (parity 0.1.11) |

Hordecode is an independent product on an opencode 1.19.6 base. Upstream and MiMo Code releases are
reviewed, and single changes are taken when they help. The file-level ownership map is in [UPSTREAM-MAP.md](UPSTREAM-MAP.md): more than
2,000 files are Hordecode's own and more than 1,100 upstream files carry Hordecode changes.
How upstream releases are reviewed is in [ROADMAP.md](../ROADMAP.md).

### Repository layout

Some trees come from upstream and are not Hordecode documentation: `packages/web`, `packages/docs`, `infra/`, `github/`
and `sst.config.ts`. Hordecode's own text is the README, the files in this folder and the packages marked Hordecode in
[UPSTREAM-MAP.md](UPSTREAM-MAP.md).

## Get help

- [Troubleshooting](https://hordecode.com/docs/troubleshooting/), or ask the agent itself: it has a skill about Hordecode.
- Bugs and ideas: [GitHub issues](https://github.com/siliconstencil/hordecode/issues). Security problems:
  [SECURITY.md](../SECURITY.md).

## Origins and license

Hordecode is built and maintained by [Silicon Stencil](https://siliconstencil.com) under the [MIT license](../LICENSE).
It started from [opencode](https://github.com/anomalyco/opencode); its supervisor and harness are based on designs from
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Today it is developed independently and is not affiliated with or
endorsed by either project. Existing opencode config files, plugins and MCP servers keep working.

MiMo Code is published under the MIT license together with Xiaomi's [Use Restrictions](../USE_RESTRICTIONS.md), which apply
to MiMo Code and its derivatives; that file is included unchanged.
