<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">为无法在一次对话中完成的工作而生的 AI 编码代理。</p>
<p align="center">
  <a href="https://hordecode.com">网站</a> |
  <a href="https://hordecode.com/docs/">文档</a> |
  <a href="CHANGELOG.md">更新日志</a>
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

<p align="center">这是译文；以英文版 <a href="README.md">README</a> 为准。</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode 在执行 git push 前请求确认"></p>

## Hordecode 是什么？

Hordecode 是一个面向 AI 编码代理的开源平台，在你的终端中运行。你用日常语言说出想做的事，它会阅读你的项目、修改文件、运行命令和测试，并把每一步都展示给你。

Hordecode 为一次请求之外的工作而构建：持续数天的工作、不能遗忘的决策、可以并行推进的部分，以及需要你确认的操作。语言模型每次会话都从零开始。Hordecode 是模型周围负责记忆、规划、委派、检查和提问的那一部分。

名字说明了它的工作方式：一群协同工作的代理（horde），以及一个掌握全局的监督者。

| 你的需求 | Hordecode 提供 |
| --- | --- |
| 持续数天的工作 | 检查点、上下文满后的重建、停止或崩溃后的恢复 |
| 了解你项目的代理 | 项目记忆、跨所有历史会话搜索、`/dream` 和 `/distill` |
| 同时推进多件事 | 子代理、在各自 git worktree 中运行的子会话、全局实时视图 |
| 按标准完成的工作 | Harness 和 research 流水线、工作流、`/goal`、`/contract` |
| 重复执行的任务 | 定时任务和循环 |
| 掌控权 | 权限询问、项目信任、你的回答记录 |
| 可控成本 | 支出上限、实时成本、提供方用量计量 |
| 你自己的工具 | 超过 200 个提供方、本地模型、MCP 服务器、插件、技能 |

无论是跨多个会话或多个代理的工作，还是中间的小改动，都可以使用它。

## 安装

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

然后打开你的项目文件夹并启动：

```bash
cd my-project
horde
```

首次启动时，输入 `/connect` 并选择一个提供方：API 密钥、ChatGPT Plus/Pro、GitHub Copilot、OpenCode 套餐或本地模型。目录中有超过 200 个提供方。Hordecode 免费，你只需向所选的模型提供方付费。

## 它能做什么

### 长周期工作

- **检查点。** 工作过程中，Hordecode 会保存会话状态：目标、决策、规则、文件和下一步。
- **重建。** 当上下文满了，会话会从检查点继续。你也可以随时用 `/rebuild` 执行。
- **恢复。** 崩溃后重新打开会话即可继续；`/recover` 可以继续被中断的轮次。如果回答中途连接断开，回答会从中断的地方继续。
- **目标与契约。** `/goal` 让代理持续工作，直到裁判模型认为目标已达成。`/contract` 只有在你的检查命令通过时才接受结果。
- **返回回顾。** 离开一段时间后回来，一段简短的说明会告诉你当前进展。

了解更多：[long-work continuity](docs/FEATURE-REFERENCE.md#2-long-work-continuity)。

### 记忆

- **项目记忆。** 说一句“记住……”之后的会话就会知道。最重要的规则和决策会在会话开始时加载。
- **按词和按含义搜索。** 关键词搜索立即可用。语义搜索和二次排序在你的电脑上运行，需要时再开启。
- **完整历史。** 代理可以找到早期会话中的原话、命令和结果。
- **会改进的记忆。** `/dream` 会整理零散的笔记。`/distill` 会把你重复做的工作变成技能、代理或命令。

记忆以纯 Markdown 文件的形式保存在你的电脑上。删除条目始终需要你的确认。

了解更多：[memory and recall](docs/FEATURE-REFERENCE.md#1-memory-and-recall)。

### 代理群

- **子代理。** 主代理把调研、审查或实现交给子代理，自己继续工作。默认最多 8 个同时运行，子代理也可以有自己的助手。
- **每个代理可用不同模型。** 强模型负责规划，更便宜或本地的模型处理简单部分。
- **子会话。** 独立任务作为完整会话运行，如有需要可各自在自己的 git worktree 中进行，并在你同意后合并。
- **实时视图。** 侧边栏显示每个代理、它在做什么以及运行了多久。点击即可打开对应会话。
- **消息。** 代理和会话之间可以互发消息。同一台电脑上的 Hordecode 窗口在你开启后也可以互通。
- **共享任务看板。** 任务在关闭前对所有代理可见。
- **顾问。** 第二个模型可以审视有风险的工作并添加简短备注。用 `/advisor` 开启。

了解更多：[agents and delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation)。

### 流水线与自动化

- **Harness。** 一个包含 16 个技能的模式，用于严谨构建：头脑风暴、规划、先写测试、调试、审查、验证等。
- **Research。** 一个包含九个步骤的模式，从问题走到书面决策。`/deep-research` 会派出多个代理搜索并写出一份报告。
- **工作流。** 按固定顺序、并行或依次运行多个代理的脚本。内置四个，你也可以自己编写。中断的工作流可以恢复。
- **定时任务。** 例如“每个工作日 9 点检查构建”。任务在 Hordecode 打开时运行，错过的一次会在之后补上。其中的 shell 命令需要你的批准。
- **技能。** 内置 23 个技能，例如用于 PDF 文件和科学论文。用一个 Markdown 文件就能添加你自己的技能。

了解更多：[pipelines and automation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation)、[skills](docs/FEATURE-REFERENCE.md#5-skills)。

### 控制与安全

- **危险操作前先询问。** 删除、修改系统，以及使用 `git push` 或 `npm publish` 等命令发布内容时，即使在自动模式下也会每次询问。
- **三个级别。** `careful` 在每次更改前询问，`normal` 遵循你的规则，`auto` 自主工作，但仍会就上述操作询问。
- **项目信任。** 你不信任的项目不能运行自己的代码、放宽你的规则或把你的密钥发送到其他地址。
- **记录。** `/approvals` 显示询问过什么、你如何回答，并可以撤回某项权限。
- **安全编辑。** 代理在修改文件前必须先读取，并能发现文件被他人修改的情况。
- **按需增强。** 可以开启 Linux 的 experimental shell 沙箱和可检测篡改的权限日志。

了解更多：[advisor and guards](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety)、[permissions, trust and approvals](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals)。

### 成本

- **实时成本。** 侧边栏显示成本、token 和上下文，并包含所有子代理。
- **支出上限。** 可以为一个会话（含其所有子代理）或一天设置上限。达到上限时，打开的会话会询问你，后台工作会停止。
- **用量计量。** 对于支持上报的订阅，你可以看到剩余额度以及何时重置。

了解更多：[budget and usage](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices)。

### 你的数据

- **全部在本地。** 会话和记忆保存在你电脑上的数据库和文件中。
- **有序保存。** 旧会话会移入带校验备份的压缩月度归档，需要时可以再次打开。用 `db.cold_after_days` 设置天数。
- **带上你的会话。** 使用 `horde session import-claude`、`import-codex` 和 `import-opencode` 导入以前的 Claude Code、Codex 和 opencode 会话。

了解更多：[storage and archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations)。

## 第一步

像普通消息一样输入这些内容：

| 这样说 | 会发生什么 |
| --- | --- |
| "给我讲讲这个项目。" | 它会阅读代码并给出解释。 |
| "记住这个项目使用 Bun。" | 之后的会话会记得。 |
| "在后台审查未提交的更改。" | 一个子代理会在自己的会话中工作并回报结果。 |
| "每个工作日 9 点检查构建。" | 会创建一个定时任务；它在 Hordecode 打开时运行。 |

命令以 `/` 开头。输入 `/` 可以看到全部命令及简短说明。首先值得了解的命令：

| 用途 | 命令 |
| --- | --- |
| 长周期工作 | `/goal`, `/contract`, `/rebuild`, `/recover` |
| 代理与后台工作 | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| 调研与审查 | `/deep-research`, `/review`, `/diff` |
| 记忆 | `/dream`, `/distill` |
| 控制 | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

每个命令的说明：[Guide](docs/GUIDE.md#commands)。

## 模式

按 `Tab` 切换。

- **build**：默认模式，用于直接修改。
- **plan**：查看和规划，但不修改你的代码。
- **harness**：按固定步骤进行构建：规划、先写测试、实现、审查、验证。
- **research**：用于需要来源、证据和决策的问题。

两个 experimental 模式在你在配置中开启之前保持关闭；参见 [feature reference](docs/FEATURE-REFERENCE.md#31-modes-tab-switches)：

- **max**：每一步生成多个候选答案，由裁判选出一个，并且只执行这一个。它会使用更多模型调用，因此成本更高。
- **orchestrator**：把所有工作交给子会话并进行协调，也可以跨多个项目。

## 安全与隐私

- Hordecode 在删除文件、发布内容或修改系统前会先询问，你未信任的项目不能放宽规则。
- 会话和记忆保存在你的电脑上。模型回答所需的内容会发送给你选择的提供方。
- 没有产品遥测。[每一个网络连接](docs/NETWORK.md)都已列出，并说明了如何关闭。
- 权限询问不是沙箱。要获得完全隔离，请使用容器或虚拟机；参见 [SECURITY.md](SECURITY.md)。

> [!WARNING]
> Hordecode 正在积极开发中（0.1.x）。升级前请备份你的数据文件夹；`horde debug paths` 可显示其位置（`data`）。

## 了解更多

- [文档](https://hordecode.com/docs/)
- [指南](docs/GUIDE.md)：工作原理、使用场景、全部工具、我们的测量结果
- [配置](docs/CONFIGURATION.md) 和 [功能参考](docs/FEATURE-REFERENCE.md)
- [故障排除](https://hordecode.com/docs/troubleshooting/)
- [已知限制](CHANGELOG.md#known-limitations) 和 [安全政策](SECURITY.md)
- [参与贡献](CONTRIBUTING.md) 和 [路线图](ROADMAP.md)

## 起源与许可证

Hordecode 由 [Silicon Stencil](https://siliconstencil.com) 在 [MIT license](LICENSE) 下构建和维护。
它起源于 [opencode](https://github.com/anomalyco/opencode)；其监督者和 harness 基于
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) 的设计。如今它独立开发，与上述任一项目均无关联，也未获其认可。现有的 opencode 配置文件、插件和 MCP 服务器仍可继续使用。

MiMo Code 在 MIT license 下发布，同时受 Xiaomi 的 [Use Restrictions](USE_RESTRICTIONS.md) 约束，该限制适用于 MiMo Code 及其衍生项目；该文件原样包含在内。

<!-- translated from README.md 6b581d71e468 -->
