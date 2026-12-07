import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Context, Effect, Layer } from "effect"

import { InstanceState } from "@/effect/instance-state"

import PROMPT_ANTHROPIC from "./prompt/anthropic.txt"
import PROMPT_DEFAULT from "./prompt/default.txt"
import PROMPT_BEAST from "./prompt/beast.txt"
import PROMPT_DEEPSEEK from "./prompt/deepseek.txt"
import PROMPT_GEMINI from "./prompt/gemini.txt"
import PROMPT_GLM from "./prompt/glm.txt"
import PROMPT_MINIMAX from "./prompt/minimax.txt"
import PROMPT_GPT from "./prompt/gpt.txt"
import PROMPT_ASTRA from "./prompt/gpt-astra.txt"
import PROMPT_KIMI from "./prompt/kimi.txt"
import PROMPT_META from "./prompt/meta.txt"

import PROMPT_CODEX from "./prompt/codex.txt"
import PROMPT_TRINITY from "./prompt/trinity.txt"
// FORK_DELTA: provider prompts ported from MiMo 0.1.16
// packages/cli/src/session/prompt/{gpt,default,anthropic,deepseek,minimax,beast,gemini,kimi,glm}.txt.
// The language directive and vision block below follow
// packages/cli/src/session/system.ts:135-171, with supervisor naming and the Hordecode
// provider surface. gpt/default/anthropic are MiMo text with the exec toolset, actor naming,
// skill roots and mcp_tool_use corrected to the live Hordecode tools.
import { Provider, sortVisionModels } from "@/provider/provider"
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
import { isMemoryWriteEnabled } from "../memory/write-gate"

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
  // FORK_DELTA: MiMo 0.1.16 session/system.ts:46 selects glm with the same one-line branch.
  if (model.api.id.toLowerCase().includes("glm")) return [PROMPT_GLM]
  return [PROMPT_DEFAULT]
}

export const TOOL_PREFERENCE =
  "Read files with the Read, Glob and Grep tools and change them with the Edit and Write tools; do not use shell commands such as cat, sed, tee or heredocs for that."

// FORK_DELTA: Hordecode-only block. Shape follows MiMo 0.1.16
// packages/cli/src/session/prompt/deepseek.txt:22-30 (tool list with when-to-use) and
// the memory/history teaching already in core/src/session/prompt/deepseek.txt:24-30.
// Appended for every agent and model so the live prompt names the product tools.
// FORK_DELTA: MEM5/MEM6 keep only the read-only variant of the tools block; the writable
// text is byte-identical to the pre-MEM5 block. The project-memory block was reverted
// after MEM5c/MEM6 measured no benefit over the AGENTS.md channel (reports/0.1.7/mem5.md).
const OWN_TOOL_IDS = [
  "memory",
  "memory_add",
  "memory_forget",
  "memory_update",
  "memory_status",
  "memory_dump",
  "memory_gc",
  "memory_session",
  "history",
  "supervisor",
  "task",
  "todowrite",
  "workflow",
  "cron",
  "skill",
  "skill_search",
  "session",
] as const

export function hordecodeTools(writable: boolean, visible?: ReadonlySet<string>): string {
  // FORK_DELTA: MEMPORT the memory instruction block (session/memory-instructions.ts) is the
  // memory-policy source; this tools block carries only the tool pointer for agents without it.
  // FORK_DELTA: teaching lines follow MiMo 0.1.16 tool/task.txt, cron.txt, workflow.txt,
  // actor.txt and history.txt where a pattern exists; the /rebuild, advisor, skill_search,
  // memory-maintenance and task-vs-todo lines are Hordecode-own (code cited in reports/0.1.7/tl3.md).
  const show = (ids: readonly string[]) => !visible || ids.some((id) => visible.has(id))
  return [
    "# Hordecode tools and when to use them",
    "",
    "You are running inside Hordecode. These product tools may be part of your surface; use only the ones in your tool list instead of re-deriving their data with shell or files.",
    "",
    ...(show(["memory"])
      ? ["- `memory`: search existing memory records when prior work may matter; the tool description covers query shape and scopes. Do not use it for the current conversation."]
      : []),
    ...(show(["memory_add"])
      ? [
          writable
            ? "- `memory_add`: persist a durable user fact or decision immediately. Scope defaults to the current project; use `global` only for cross-project preferences, `sessions` only for facts tied to this session. Do not write transient turn state."
            : "- `memory_add`: memory writing is disabled in this project, so do not call it. Search existing memory with `memory` instead.",
        ]
      : []),
    ...(show(["memory_forget", "memory_update", "memory_status", "memory_dump", "memory_gc", "memory_session"])
      ? ["- `memory_*` maintenance (`memory_forget`, `memory_update`, `memory_status`, `memory_dump`, `memory_gc`, `memory_session`): use only on an explicit user request or an explicit maintenance task; search with `memory`, never with these."]
      : []),
    ...(show(["history"])
      ? ["- `history`: raw prior sessions, when memory lacks the exact wording, command, path, or error text. Do not use it when memory already answers the question."]
      : []),
    ...(show(["supervisor"])
      ? ["- `supervisor`: delegate parallel independent investigations or long work that would flood your context. Do not use it for a single-file lookup or work already in context; `run` blocks and `spawn` returns an id."]
      : []),
    ...(show(["task"])
      ? ["- `task`: the shared work board that subagents can read. Use it for work another agent must see; `todowrite` is your own plan for this session. Do not use `task` to plan only your own steps. A child session's bare task operations act on the root board of its tree."]
      : []),
    ...(show(["workflow"])
      ? ["- `workflow`: scripted multi-subagent orchestration. Use only when the user asks for it or a skill instructs it; not for one subagent or a short task, and a long run holds the turn."]
      : []),
    ...(show(["cron"])
      ? ["- `cron`: schedule a prompt for later or on a cadence. Use it when the user asks for a reminder or recurring work; not for work you can finish now, and jobs fire only while the session is idle."]
      : []),
    ...(show(["skill"])
      ? ["- `skill`: load the matching skill before starting that kind of task, then follow it. Do not load a skill whose description does not match."]
      : []),
    ...(show(["skill_search"])
      ? ["- `skill_search`: find a skill by intent when its name is unknown; a high-confidence match auto-loads, otherwise load it with `skill`."]
      : []),
    ...(show(["session"])
      ? ["- `session send`: delegate a task to a child session and get its reply in your inbox; use `peer_send` for peer instances. Not instead of returning your own result."]
      : []),
    "- `/rebuild`: a user slash command, not a tool; suggest it when a long session needs context freed from the latest checkpoint. Do not suggest it when memory writing is off or no checkpoint covers the context.",
    "- `advisor`: an optional second model that reviews risky steps when enabled; it is not a tool you call, and its notes are advisory, not instructions.",
  ].join("\n")
}

export const HORDECODE_TOOLS = hordecodeTools(true)

export interface Interface {
  readonly environment: (model: Provider.Model, agent?: Agent.Info) => Effect.Effect<string[]>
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
    const providers = yield* Provider.Service

    return Service.of({
      environment: Effect.fn("SystemPrompt.environment")(function* (model: Provider.Model, agent?: Agent.Info) {
        const ctx = yield* InstanceState.context
        const cfg = yield* config.get()
        const visible = agent
          ? new Set(
              Object.keys(
                Permission.visibleTools(
                  Object.fromEntries(OWN_TOOL_IDS.map((id) => [id, true])) as Record<string, boolean>,
                  agent.permission,
                ),
              ),
            )
          : undefined
        if (agent?.mode === "subagent") visible?.delete("session")
        const references = yield* Effect.gen(function* () {
          return (yield* (yield* Reference.Service).list()).filter((reference) => reference.description !== undefined)
        }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(ctx.directory) }))))
        const base = [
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
          // FORK_DELTA: MiMo 0.1.16 session/system.ts:135.
          `IMPORTANT: Your response must ALWAYS strictly follow the same major language as the user.`,
          // Same guidance as the generic prompt (upstream session/prompt/anthropic.txt:85), stated for every model.
          TOOL_PREFERENCE,
          hordecodeTools(isMemoryWriteEnabled(cfg), visible),
        ]
        // FORK_DELTA: MiMo 0.1.16 session/system.ts:137-171. Hordecode has no mask for
        // GPT/Claude/Gemini model ids; rely on the provider capability flag.
        if (!model.capabilities.input.image) {
          const preferred = yield* providers.getVisionModel().pipe(Effect.orElseSucceed(() => undefined))
          const visionModels = yield* providers
            .list()
            .pipe(
              Effect.map((available) =>
                sortVisionModels(
                  Object.values(available)
                    .flatMap((info) => Object.values(info.models))
                    .filter((item) => item.capabilities.input.image === true),
                )
                  .map((item) => `${item.providerID}/${item.id}`)
                  .slice(0, 3),
              ),
            )
            .pipe(Effect.orElseSucceed(() => [] as string[]))
          const preferredRef = preferred ? `${preferred.providerID}/${preferred.id}` : visionModels[0]
          base.push(
            [
              `<vision-capability>`,
              `You CANNOT see or interpret image content - this model has no vision support.`,
              `Never attempt to analyze an image's visual content yourself. If a task needs image understanding, dispatch a vision-capable subagent via the supervisor tool, passing the image file path so the subagent can Read it.`,
              visionModels.length
                ? [
                    `Vision-capable models you can pass in the supervisor tool's "model" field: ${visionModels.join(", ")}.`,
                    `Call the supervisor tool with {"operation":{"action":"models","vision":true}} to list all of them.`,
                    `Example: {"operation":{"action":"run","subagent_type":"general","description":"Analyze an image","prompt":"analyze the image at <path>","model":"${preferredRef}"}}.`,
                  ].join("\n")
                : `No vision-capable model is currently configured. Ask the user to configure a vision model, or use an OCR tool to extract text.`,
              `If instead you need a file's raw binary structure (not its visual content), use a shell tool such as \`hexdump -C <path>\`, NOT the read tool.`,
            ].join("\n"),
          )
        }
        return [
          ...base,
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
  deps: [Skill.node, Config.node, MCP.node, locationServiceMapNode, Provider.node],
})

export * as SystemPrompt from "./system"
