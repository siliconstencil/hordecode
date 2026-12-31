<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">The AI coding agent for work that doesn't fit in one turn.</p>
<p align="center">
  <a href="https://hordecode.com">Website</a> |
  <a href="https://hordecode.com/docs/">Docs</a> |
  <a href="CHANGELOG.md">Changelog</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/hordecode"><img alt="npm" src="https://img.shields.io/npm/v/hordecode?style=flat-square" /></a>
  <a href="https://github.com/siliconstencil/hordecode/actions/workflows/fork-typecheck.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/siliconstencil/hordecode/fork-typecheck.yml?style=flat-square&branch=main" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode asks before a git push"></p>

## What is Hordecode?

Hordecode is an open source platform for AI coding agents, and it runs in your terminal. You say what you
want in plain words. It reads your project, changes files, runs commands and tests, and shows you every step.

Hordecode is built for the work around a single request: the work that takes days, the decisions that must not be
forgotten, the parts that can run side by side, and the actions that need your yes. A language model starts every session
from zero. Hordecode is the part around the model that remembers, plans, delegates, checks and asks.

The name says how it works: a horde of agents working together, with a supervisor that keeps track of all of them.

| You need | Hordecode gives you |
| --- | --- |
| Work that lasts for days | Checkpoints, rebuild after a full context, recovery after a stop or crash |
| An agent that knows your project | Project memory, search in all earlier sessions, `/dream` and `/distill` |
| Many things at the same time | Subagents, child sessions in their own git worktree, a live view of all of them |
| Work done to a standard | Harness and research pipelines, workflows, `/goal`, `/contract` |
| Jobs that repeat | Scheduled jobs and loops |
| Control | Permission questions, project trust, a record of your answers |
| Known costs | Spend limits, live cost, provider usage meters |
| Your own tools | More than 200 providers, local models, MCP servers, plugins, skills |

Use it for work that spans many sessions or many agents, and for the small change in between.

## Install

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Then open your project folder and start it:

```bash
cd my-project
horde
```

On the first start, type `/connect` and choose a provider: an API key, ChatGPT Plus/Pro, GitHub Copilot, an OpenCode
plan or a local model. More than 200 providers are in the catalog. Hordecode is free; you pay only your model provider.

## What it can do

### Long work

- **Checkpoints.** While you work, Hordecode saves the state of the session: the goal, decisions, rules, files and next step.
- **Rebuild.** When the context is full, the session goes on from the checkpoint. `/rebuild` does it when you want.
- **Recovery.** After a crash, open the session again and continue; `/recover` continues an interrupted turn. When a
  connection drops in the middle of an answer, the answer goes on from where it stopped.
- **Goals and contracts.** `/goal` lets the agent work on until a judge model says the goal is met. `/contract` accepts the
  work only when your check commands pass.
- **Return recap.** Come back after a break and a short note tells you where things stand.

More: [long-work continuity](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Memory

- **Project memory.** Say "remember that ..." and a later session knows it. The most important rules and decisions are
  loaded when a session starts.
- **Search by word and by meaning.** Word search works at once. Search by meaning and a second ranking step run on your own
  computer; you turn them on when you want them.
- **Full history.** The agent can find the exact words, commands and results of earlier sessions.
- **Memory that improves.** `/dream` brings scattered notes together. `/distill` turns work you repeat into skills, agents or
  commands.

Memory is stored as plain Markdown files on your computer. Removing an entry always needs your yes.

More: [memory and recall](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### A horde of agents

- **Subagents.** The main agent gives research, review or implementation to subagents and keeps working. Up to 8 run at the
  same time by default, and a subagent can have its own helpers.
- **Any model for any agent.** A strong model can plan while a cheaper or a local one does the simple parts.
- **Child sessions.** Independent tasks run as full sessions, each in its own git worktree if you want, and are merged when
  you agree.
- **Live view.** The sidebar shows every agent, what it does and how long it has run. Click one to open its session.
- **Messages.** Agents and sessions send each other messages. Hordecode sessions in separate terminals on the same computer can do it too, when you
  turn it on.
- **Shared task board.** Tasks stay visible for all agents until they are closed.
- **Advisor.** A second model can look over risky work and add short notes. You turn it on with `/advisor`.

More: [agents and delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines and automation

- **Harness.** A mode with 16 skills for careful building: brainstorm, plan, test first, debug, review, verify and more.
- **Research.** A mode with nine steps, from the question to a written decision. `/deep-research` sends several agents to
  search and writes one report.
- **Workflows.** Scripts that run many agents in a fixed order, in parallel or one after the other. Four are built in, and
  you can write your own. A workflow that was interrupted can be resumed.
- **Scheduled jobs.** "Check the build every weekday at 9." Jobs run while Hordecode is open, and one missed run is made up
  for later. Shell commands in them need your approval.
- **Skills.** 23 skills are included, for example for PDF files and scientific papers. Add your own with one Markdown file.

More: [pipelines and automation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Control and safety

- **Questions before risky actions.** Deleting, changing your system, and publishing with commands such as `git push` or
  `npm publish` are asked each time, also in automatic mode.
- **Three levels.** `careful` asks before every change, `normal` follows your rules, `auto` works on its own and still asks
  for the actions above.
- **Project trust.** A project you do not know cannot run its own code, loosen your rules or send your keys to another
  address.
- **A record.** `/approvals` shows what was asked and what you answered, and takes a permission back.
- **Safe edits.** The agent must read a file before it changes it, and sees when the file was changed by someone else.
- **More when you need it.** An experimental shell sandbox for Linux and a tamper-evident permission log can
  be turned on.

More: [advisor and guards](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [permissions, trust and approvals](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Cost

- **Live cost.** The sidebar shows cost, tokens and context, with all subagents included.
- **Spend limits.** Set a limit for a session with all its subagents, or for a day. At the limit an open session asks you
  and background work stops.
- **Usage meters.** For subscriptions that report it, you see how much of your allowance is left and when it resets.

More: [budget and usage](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Your data

- **Everything local.** Sessions and memory stay in a database and in files on your computer.
- **Kept in order.** Old sessions move to compressed monthly archives, with checked backups, and open again when you need
  them. Set after how many days with `db.cold_after_days`.
- **Bring your sessions.** Import earlier Claude Code, Codex and opencode sessions with `horde session import-claude`,
  `import-codex` and `import-opencode`.

More: [storage and archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## First steps

Type these as normal messages:

| Say this | What happens |
| --- | --- |
| "Explain this project to me." | It reads the code and answers. |
| "Remember that this project uses Bun." | A later session knows it. |
| "Review the open changes in the background." | A subagent works in its own session and reports back. |
| "Check the build every weekday at 9." | A scheduled job is created; it runs while Hordecode is open. |

Commands start with `/`. Type `/` to see all of them with a short description. The ones to know first:

| For | Commands |
| --- | --- |
| Long work | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agents and background work | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Research and review | `/deep-research`, `/review`, `/diff` |
| Memory | `/dream`, `/distill` |
| Control | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

What each one does: [Guide](docs/GUIDE.md#commands).

## Modes

Press `Tab` to switch.

- **build**: the default, for direct changes.
- **plan**: looks and plans without changing your code.
- **harness**: build work in fixed steps: plan, test first, implement, review, verify.
- **research**: questions that need sources, evidence and a decision.

Two experimental modes are off until you turn them on in the config; see the [feature reference](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: several candidate answers are made for each step, a judge picks one and only that one runs. It uses more
  model calls, so it costs more.
- **orchestrator**: gives all the work to child sessions and coordinates them, also across several projects.

## Safety and privacy

- Hordecode asks before it deletes files, publishes something or changes your system, and a project you have not trusted cannot loosen the rules.
- Sessions and memory are stored on your computer. What a model needs to answer is sent to the provider you chose.
- There is no product telemetry. [Every network connection](docs/NETWORK.md) is listed, with how to turn it off.
- Permission questions are not a sandbox. For full isolation use a container or a virtual machine; see
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode is in active development (0.1.x). Back up your data folder before an upgrade; `horde debug paths` shows where it is (`data`).

## Learn more

- [Documentation](https://hordecode.com/docs/)
- [Guide](docs/GUIDE.md): how everything works, use cases, all tools, our measurements
- [Configuration](docs/CONFIGURATION.md) and [feature reference](docs/FEATURE-REFERENCE.md)
- [Troubleshooting](https://hordecode.com/docs/troubleshooting/)
- [Known limitations](CHANGELOG.md#known-limitations) and [security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md) and [roadmap](ROADMAP.md)

## Origins and license

Hordecode is built and maintained by [Silicon Stencil](https://siliconstencil.com) under the [MIT license](LICENSE).
It started from [opencode](https://github.com/anomalyco/opencode); its supervisor and harness are based on designs from
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Today it is developed independently and is not affiliated with or
endorsed by either project. Existing opencode config files, plugins and MCP servers keep working.

MiMo Code is published under the MIT license together with Xiaomi's [Use Restrictions](USE_RESTRICTIONS.md), which apply
to MiMo Code and its derivatives; that file is included unchanged.
