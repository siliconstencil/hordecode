import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Context, Effect, Layer } from "effect"

import { InstanceState } from "@/effect/instance-state"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "@/agent/config"

import PROMPT_ANTHROPIC from "./prompt/anthropic.txt"
import PROMPT_DEFAULT from "./prompt/default.txt"
import PROMPT_BEAST from "./prompt/beast.txt"
import PROMPT_DEEPSEEK from "./prompt/deepseek.txt"
import PROMPT_GEMINI from "./prompt/gemini.txt"
import PROMPT_MINIMAX from "./prompt/minimax.txt"
import PROMPT_GPT from "./prompt/gpt.txt"
import PROMPT_ASTRA from "./prompt/gpt-astra.txt"
import PROMPT_KIMI from "./prompt/kimi.txt"
import PROMPT_META from "./prompt/meta.txt"

import PROMPT_CODEX from "./prompt/codex.txt"
import PROMPT_TRINITY from "./prompt/trinity.txt"
import type { Provider } from "@/provider/provider"
import { Agent } from "@/agent/agent"
import { Permission } from "@/permission"
import { Skill } from "@/skill"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { Location } from "@opencode-ai/core/location"
import { LocationServiceMap } from "@opencode-ai/core/location-services"
import { locationServiceMapLayer } from "../project/config-plugin-gate"
import { Reference } from "@opencode-ai/core/reference"
import { MCP } from "@/mcp"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Config } from "@/config/config"

export function provider(model: Provider.Model) {
  if (model.api.id.includes("muse")) {
    const name = model.api.id.includes("muse-glimmer") ? "Muse Glimmer" : "Muse Spark"
    return [PROMPT_META.replaceAll("{{MODEL_NAME}}", name)]
  }
  if (model.api.id.includes("gpt-4") || model.api.id.includes("o1") || model.api.id.includes("o3"))
    return [PROMPT_BEAST]
  if (model.api.id.includes("gpt")) {
    if (model.api.id.includes("gpt-6")) return [PROMPT_ASTRA]
    if (model.api.id.includes("codex")) {
      return [PROMPT_CODEX]
    }
    return [PROMPT_GPT]
  }
  if (model.api.id.includes("gemini-")) return [PROMPT_GEMINI]
  if (model.api.id.includes("claude")) return [PROMPT_ANTHROPIC]
  if (model.api.id.toLowerCase().includes("trinity")) return [PROMPT_TRINITY]
  if (
    model.api.id.toLowerCase().includes("kimi") ||
    ["kimi-for-coding", "moonshotai", "moonshotai-cn"].includes(model.providerID)
  )
    return [PROMPT_KIMI]
  // FORK_DELTA: opencode 1.19.6 packages/opencode/src/session/system.ts:24-51 has no
  // deepseek/minimax branch; select the prompts core already ships
  // (core/src/session/system.ts:36,38; core/src/session/prompt/deepseek.txt:1 names
  // memory/history).
  if (model.api.id.toLowerCase().includes("deepseek")) return [PROMPT_DEEPSEEK]
  if (model.api.id.toLowerCase().includes("minimax")) return [PROMPT_MINIMAX]
  return [PROMPT_DEFAULT]
}

export const TOOL_PREFERENCE =
  "Read files with the Read, Glob and Grep tools and change them with the Edit and Write tools; do not use shell commands such as cat, sed, tee or heredocs for that."

// FORK_DELTA: Hordecode-only block. Shape follows MiMo 0.1.16
// packages/cli/src/session/prompt/deepseek.txt:22-30 (tool list with when-to-use) and
// the memory/history teaching already in core/src/session/prompt/deepseek.txt:24-30.
// Appended for every agent and model so the live prompt names the product tools.
export const HORDECODE_TOOLS = [
  "# Hordecode tools and when to use them",
  "",
  "You are running inside Hordecode. These product tools are part of your surface; use them instead of re-deriving their data with shell or files.",
  "",
  "- `memory`: search before answering any question about prior work, decisions, or project conventions. A hit is authoritative: if it returned a record, do not claim you have none. When scope is omitted it searches the current project and global memory.",
  "- `memory_add`: persist a durable user fact or decision immediately. Scope defaults to the current project; use `global` only for cross-project preferences, `sessions` only for facts tied to this session.",
  "- `history`: raw prior sessions, when memory lacks the exact wording, command, path, or error text.",
  "- checkpoint/rebuild: the checkpoint carries recent work across compaction; `/rebuild` restores it. Keep durable facts in `memory_add`, because a checkpoint summarizes and does not keep every detail.",
  "- `supervisor`: delegate parallel independent investigations or long work that would flood your context. Not for trivial single-file lookups or answers already in context.",
  "- `task`: the shared work board that subagents can read. `todo`: your own plan for this session. Use `task` for multi-step delegated work, `todo` for your own steps.",
  "- `workflow`: scripted multi-subagent orchestration. Use only when the user asks for it or a skill instructs it.",
  "- `cron`: schedule a prompt for later or on a cadence. Use it when the user asks for a reminder or recurring work.",
  "- `skill`: load the matching skill before starting that kind of task, then follow it.",
  "- `session send`: message another session or child; its reply arrives in your inbox. Use it for peer coordination, not instead of answering the user.",
  "- Project memory: the system reminder names this project's MEMORY.md. Edit it when a durable project rule or decision appears; use notes.md for scratch.",
].join("\n")

// FORK_DELTA: MiMo 0.1.16 packages/cli/src/session/llm.ts:87-179 pushes this block into
// every main/peer actor's system prompt; Hordecode had only the tools line above.
// Paths are placeholders so the prompt prefix stays cacheable; the real paths ride
// memoryPathsReminder() in the system prompt.
export function servesMemoryPrompt(agentName: string, supervisorModes: readonly string[]): boolean {
  if (SYSTEM_SPAWNED_AGENT_TYPES.has(agentName)) return false
  return !supervisorModes.includes("subagent")
}

export const MEMORY_INSTRUCTIONS = [
  "# Memory system",
  "",
  "You have a persistent file-based memory system. Four file types:",
  "",
  "- Project memory at `<memory>/projects/<project_id>/MEMORY.md` - persistent across all sessions in this project. Contains project context, rules, architecture decisions, durable cross-task knowledge.",
  "- Session checkpoint at `<memory>/sessions/<session_id>/checkpoint.md` - the current session's structured state, written ONLY by the checkpoint-writer subagent.",
  "- Per-task progress at `<memory>/sessions/<session_id>/tasks/<id>/progress.md` - writer-derived splitover; read on demand.",
  "- Global memory at `<memory>/global/MEMORY.md` - user-level preferences and cross-project feedback.",
  "",
  "The memory tool resolves the real project and session keys. Their real paths are in a system reminder in the conversation; use those paths in tool calls. Use `memory` to search; read a returned path for the full body.",
  "The checkpoint writer is the sole curator of the structured files. You do not maintain them mid-task; the writer extracts everything from the conversation at checkpoint events.",
  "",
  "## When to edit MEMORY.md directly",
  "",
  "You may edit MEMORY.md when:",
  "- The user states a project-level rule that should hold across sessions -> ## Rules",
  "- The user states a project-level architectural decision -> ## Architecture decisions",
  "- A clearly durable cross-session fact emerges that you want available immediately -> ## Discovered durable knowledge",
  "",
  "These are exceptions, not the norm. The writer covers most extraction at checkpoint time.",
  "",
  "## Notes scratchpad",
  "",
  "You have a single legal scratchpad at `<memory>/sessions/<session_id>/notes.md`. Append entries when you want to record a quote, an unresolved question, a cross-project observation, or a note for future-self.",
  "",
  "Format each entry as `## [turn N - YYYY-MM-DDTHH:MM:SSZ]` followed by a free-form body. This is your ONLY legal scratchpad; do not create `learning.md`, `scratch.md`, or any other ad-hoc memory file.",
  "",
  "## What NOT to do",
  "",
  "- Do not edit checkpoint.md - that is the writer's domain.",
  "- Do not create memory files other than notes.md.",
  "- Do not ask the user about something memory may already record - search first with the memory tool, Grep and Read.",
  "",
  "## Active recall",
  "",
  "After a checkpoint rebuild, the checkpoint, MEMORY.md, notes.md and global MEMORY.md may already be in your context (look for the rebuild dump header). Do not read them again as whole files; use the memory tool or Grep with a keyword for a specific detail.",
  "Memory entries name functions, files, flags and paths - those are claims about a point in time. Verify before acting on a specific name.",
].join("\n")

export function memoryPathsReminder(projectMemory: string, sessionDir: string): string {
  return [
    "<system-reminder>",
    "Memory paths for this conversation:",
    `- Project memory: ${projectMemory}`,
    `- Session memory directory: ${sessionDir}/`,
    "",
    "Edit project MEMORY.md only for durable project rules, architecture decisions or discovered cross-session facts; use notes.md for scratch.",
    "Don't ask the user about something memory may already record.",
    "</system-reminder>",
  ].join("\n")
}

export interface Interface {
  readonly environment: (model: Provider.Model) => Effect.Effect<string[]>
  readonly skills: (agent: Agent.Info) => Effect.Effect<string | undefined>
  readonly mcp: (agent: Agent.Info, permission?: PermissionV1.Ruleset) => Effect.Effect<string | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SystemPrompt") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const skill = yield* Skill.Service
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const locations = yield* LocationServiceMap.Service

    return Service.of({
      environment: Effect.fn("SystemPrompt.environment")(function* (model: Provider.Model) {
        const ctx = yield* InstanceState.context
        const references = yield* Effect.gen(function* () {
          return (yield* (yield* Reference.Service).list()).filter((reference) => reference.description !== undefined)
        }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(ctx.directory) }))))
        return [
          [
            `You are powered by the model named ${model.api.id}. The exact model ID is ${model.providerID}/${model.api.id}`,
            `Here is some useful information about the environment you are running in:`,
            `<env>`,
            `  Working directory: ${ctx.directory}`,
            `  Workspace root folder: ${ctx.worktree}`,
            `  Is directory a git repo: ${ctx.project.vcs === "git" ? "yes" : "no"}`,
            `  Platform: ${process.platform}`,
            `  Today's date: ${new Date().toDateString()}`,
            `</env>`,
          ].join("\n"),
          // Same guidance as the generic prompt (upstream session/prompt/anthropic.txt:85), stated for every model.
          TOOL_PREFERENCE,
          HORDECODE_TOOLS,
          references.length === 0
            ? undefined
            : [
                "Project references provide additional directories that can be accessed when relevant.",
                "<available_references>",
                ...references
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .flatMap((reference) => [
                    "  <reference>",
                    `    <name>${reference.name}</name>`,
                    `    <path>${reference.path}</path>`,
                    ...(reference.description === undefined
                      ? []
                      : [`    <description>${reference.description}</description>`]),
                    "  </reference>",
                  ]),
                "</available_references>",
              ].join("\n"),
        ].filter((part): part is string => part !== undefined)
      }),

      skills: Effect.fn("SystemPrompt.skills")(function* (agent: Agent.Info) {
        if (Permission.disabled(["skill"], agent.permission).has("skill")) return

        // Model-facing list: skills with disable_model_invocation are not shown.
        const list = yield* skill.modelInvocable(agent)
        const maxDescription = (yield* config.get()).skill?.list_description_max

        return [
          "Skills provide specialized instructions and workflows for specific tasks.",
          "Use the skill tool to load a skill when a task matches its description.",
          // the agents seem to ingest the information about skills a bit better if we present a more verbose
          // version of them here and a less verbose version in tool description, rather than vice versa.
          Skill.fmt(list, { verbose: true, maxDescription }),
        ].join("\n")
      }),

      mcp: Effect.fn("SystemPrompt.mcp")(function* (agent: Agent.Info, permission?: PermissionV1.Ruleset) {
        const ruleset = Agent.runtimePermission(agent, permission)
        const instructions = (yield* mcp.instructions()).filter(
          (item) => item.tools.length === 0 || Permission.disabled(item.tools, ruleset).size < item.tools.length,
        )
        if (instructions.length === 0) return

        return [
          "<mcp_instructions>",
          ...instructions.flatMap((item) => [
            `  <server name="${item.name}">`,
            ...item.instructions.split("\n").map((line) => `    ${line}`),
            "  </server>",
          ]),
          "</mcp_instructions>",
        ].join("\n")
      }),
    })
  }),
)

const locationServiceMapNode = LayerNode.make({
  service: LocationServiceMap.Service,
  layer: locationServiceMapLayer,
  deps: [],
})

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Skill.node, Config.node, MCP.node, locationServiceMapNode],
})

export * as SystemPrompt from "./system"
