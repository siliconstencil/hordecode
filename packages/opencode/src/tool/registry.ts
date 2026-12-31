import { Flag } from "@opencode-ai/core/flag/flag"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { httpClient } from "@opencode-ai/core/effect/app-node-platform"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { PlanExitTool, PlanEnterTool } from "./plan"
import { Session } from "@/session/session"
import { QuestionTool } from "./question"
import { ShellTool } from "./shell"
import { ShellPrompt } from "./shell/prompt"
import { usesGPTToolset } from "./gpt"
import { Git } from "@/git"
import { EditTool } from "./edit"
import { GlobTool } from "./glob"
import { GrepTool } from "./grep"
import { ReadTool } from "./read"
import { ViewImageTool } from "./view-image"
import { TaskTool } from "./task"
import { Database } from "@opencode-ai/core/database/database"
import { TodoWriteTool } from "./todo"
import { WebFetchTool } from "./webfetch"
import { WriteTool } from "./write"
import { InvalidTool } from "./invalid"
import { SkillTool } from "./skill"
import { SkillSearchTool } from "./skill-search"
import { HistoryTool } from "./history"
import { WorkflowTool } from "./workflow"
import { SessionTool } from "./session"
import * as Tool from "./tool"
import { shellWrap } from "./shell-wrap"
import { resolveInvocationStyle } from "./invocation-style"
import { ToolJsonSchema } from "./json-schema"
import { Config } from "@/config/config"
import { Log } from "@opencode-ai/core/util"
import { TrustGate } from "@/project/trust-gate"
import { type ToolContext as PluginToolContext, type ToolDefinition } from "@opencode-ai/plugin"
import type { JSONSchema7, JSONSchema7Definition } from "@ai-sdk/provider"
import { Schema } from "effect"
import z from "zod"
import { Plugin } from "../plugin"
import { Provider } from "@/provider/provider"

import { WebSearchTool } from "./websearch"
import { LspTool } from "./lsp"
import * as Truncate from "./truncate"
import { History } from "@opencode-ai/core/history"
import { BusNode, SupervisorRegistryNode, TaskRegistryNode, MemoryNode, InboxNode, SupervisorWaiterNode, SessionCheckpointNode } from "@/effect/shared-nodes"
import { makeGlobalNode } from "@opencode-ai/core/effect/app-node"
import { ApplyPatchTool } from "./apply_patch"
import { Glob } from "@opencode-ai/core/util/glob"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer, Context } from "effect"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Format } from "../format"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import { Question } from "../question"
import { Todo } from "../session/todo"
import { LSP } from "@/lsp/lsp"
import { Instruction } from "../session/instruction"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Agent } from "../agent/agent"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "../agent/config"
import { memoryToolAllowed } from "../session/memory-teaching"
import { Skill } from "../skill"
import { Permission } from "@/permission"
import { BackgroundJob } from "@/background/job"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Shell } from "@opencode-ai/core/shell"
import { MCP } from "@/mcp"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { McpCatalog } from "@/mcp/catalog"
import { MemoryTool } from "./memory"
import { MemoryStatusTool } from "./memory-status"
import { MemoryDumpTool } from "./memory-dump"
import { MemoryGcTool } from "./memory-gc"
import { MemoryAddTool } from "./memory-add"
import { MemoryUpdateTool } from "./memory-update"
import { MemoryForgetTool } from "./memory-forget"
import { MemorySessionTool } from "./memory-session"
import { ChangeDirectoryTool } from "./change-directory"
import { PeerSendTool, PeerReceiptTool, PeerListTool } from "./peer"
import { PeerMessage } from "@/peer/message"
import { NotebookEditTool } from "./notebook-edit"
import { MultiEditTool } from "./multiedit"
import { HashlineReadTool, HashlineEditTool } from "./hashline"
import { SupervisorTool } from "./supervisor"
import { authorizeWith, makeCronTool } from "./cron"
import { McpToolSearchTool } from "./mcp-tool-search"
import { Scheduler, defaultLayer } from "@opencode-ai/cron/scheduler"
import { Worktree } from "@/worktree"

// Follows MiMo 0.1.12 packages/opencode/src/tool/registry.ts:80,101-107
const log = Log.create({ service: "tool.registry" })
const fallbackWarned = new Set<string>()
function warnShellFallbackOnce(id: string) {
  if (fallbackWarned.has(id)) return
  fallbackWarned.add(id)
  log.warn(`tool '${id}' configured with invocation_style='shell' but has no shell field; falling back to JSON`)
}

// Gate orchestration on agent mode, not name. Custom subagents must not be able
// to opt back in. Fork agents keep the tool so their schema stays byte-identical
// to the primary parent (prefix-cache parity).
export function hasSessionTool(agent?: Pick<Agent.Info, "name" | "mode">) {
  if (!agent || agent.mode !== "subagent") return true
  return SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name)
}

export function webSearchEnabled(providerID: ProviderV2.ID, flags = { exa: false, parallel: false }) {
  return (
    providerID === ProviderV2.ID.opencode ||
    providerID === ProviderV2.ID.make("opencode-go") ||
    flags.exa ||
    flags.parallel
  )
}

type TaskDef = Tool.InferDef<typeof TaskTool>
type ReadDef = Tool.InferDef<typeof ReadTool>
type SupervisorDef = Tool.InferDef<typeof SupervisorTool>

type State = {
  custom: Tool.Def[]
  builtin: Tool.Def[]
  task: TaskDef
  read: ReadDef
  supervisor: SupervisorDef
}

export interface Interface {
  readonly ids: () => Effect.Effect<string[]>
  readonly all: () => Effect.Effect<Tool.Def[]>
  readonly named: () => Effect.Effect<{ task: TaskDef; read: ReadDef; supervisor: SupervisorDef }>
  readonly tools: (model: {
    providerID: ProviderV2.ID
    modelID: ModelV2.ID
    agent: Agent.Info
    permission?: PermissionV1.Ruleset
  }) => Effect.Effect<Tool.Def[]>
  readonly reload: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ToolRegistry") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const plugin = yield* Plugin.Service
    const skill = yield* Skill.Service
    const truncate = yield* Truncate.Service
    const flags = yield* RuntimeFlags.Service
    const mcp = yield* MCP.Service
    const database = yield* Database.Service

    // GPT models get the Codex-style shell prompt; non-GPT keeps the default
    // template byte-identical. Mirrors MiMo v0.1.16 tool/registry.ts:446.
    const gptShellDescription = Effect.fnUntraced(function* (modelID: string) {
      const cfg = yield* config.get()
      const shellSource = cfg.code_origins?.shellSource
      const configured = Config.sourceMayRun(shellSource) ? cfg.shell : undefined
      const shell = Shell.acceptable(configured)
      const limits = yield* truncate.limits()
      const defaultTimeoutMs = flags.bashDefaultTimeoutMs ?? 2 * 60 * 1000
      return ShellPrompt.render(Shell.name(shell), process.platform, limits, defaultTimeoutMs, modelID).description
    })

    const invalid = yield* InvalidTool
    const task = yield* TaskTool
    const read = yield* ReadTool
    const viewimage = yield* ViewImageTool
    const question = yield* QuestionTool
    const todo = yield* TodoWriteTool
    const lsptool = yield* LspTool
    const plan = yield* PlanExitTool
    const planEnter = yield* PlanEnterTool
    const webfetch = yield* WebFetchTool
    const websearch = yield* WebSearchTool
    const shell = yield* ShellTool
    const globtool = yield* GlobTool
    const writetool = yield* WriteTool
    const edit = yield* EditTool
    const greptool = yield* GrepTool
    const patchtool = yield* ApplyPatchTool
    const skilltool = yield* SkillTool
    const skillsearch = yield* SkillSearchTool
    const history = yield* HistoryTool
    const workflow = yield* WorkflowTool
    const sessiontool = yield* SessionTool
    const agent = yield* Agent.Service
    const memorytool = yield* MemoryTool
    const memorystatustool = yield* MemoryStatusTool
    const memorydump = yield* MemoryDumpTool
    const memorygc = yield* MemoryGcTool
    const memoryadd = yield* MemoryAddTool
    const memoryupdate = yield* MemoryUpdateTool
    const memoryforget = yield* MemoryForgetTool
    const memorysessiontool = yield* MemorySessionTool
    const changedirtool = yield* ChangeDirectoryTool
    const peersend = yield* PeerSendTool
    const peerreceipt = yield* PeerReceiptTool
    const peerlist = yield* PeerListTool
    const notebookedittool = yield* NotebookEditTool
    const supervisorTool = yield* SupervisorTool
    const crontool = yield* makeCronTool(authorizeWith(shell))
    const mcpToolSearchTool = yield* McpToolSearchTool
    const multiedit = yield* MultiEditTool
    const hashlineRead = yield* HashlineReadTool
    const hashlineEdit = yield* HashlineEditTool
    const codeMode = flags.experimentalCodeMode ? yield* Effect.promise(() => import("./code-mode")) : undefined
    const codeModeTool = codeMode ? yield* codeMode.CodeModeTool : undefined

    function fromPlugin(id: string, def: ToolDefinition, directory: string, worktree: string): Tool.Def {
      // Plugin tools still expose Zod args publicly; keep that compatibility
      // boxed at the registry boundary and give the LLM the original JSON Schema.
      // Normalize missing args to `{}` once — pre-1.14.49 the code was
      // `z.object(def.args)` and Zod silently tolerated undefined (#27451, #27630).
      const args = def.args ?? {}
      const entries = Object.entries(args)
      const allZod = entries.every((entry) => isZodType(entry[1]))
      const zodParams = allZod ? z.object(args) : undefined
      const jsonSchema = zodParams ? zodJsonSchema(zodParams) : legacyJsonSchema(entries)
      const parameters = zodParams
        ? Schema.declare<unknown>((u): u is unknown => zodParams.safeParse(u).success)
        : Schema.Unknown
      return {
        id,
        parameters,
        jsonSchema,
        description: def.description,
        execute: (args, toolCtx) =>
          Effect.gen(function* () {
            // Bridge the host's Effect-based `ask` into a Promise-returning
            // function for the plugin to make sure context persists
            const bridge = yield* EffectBridge.make()
            const pluginCtx: PluginToolContext = {
              ...toolCtx,
              ask: (req) => bridge.promise(toolCtx.ask(req)),
              directory,
              worktree,
            }
            // The registry's Schema-decoded args are `unknown`; the plugin's
            // `execute` expects its zod-inferred shape (erased to a record by
            // `ToolDefinition = ReturnType<typeof tool>`), and the value was
            // already zod-validated by the Schema.declare guard above. Cast to
            // the plugin's own parameter type instead of `any` so the shape
            // stays synchronized with the plugin signature.
            const result = yield* Effect.promise(() => def.execute(args as Parameters<typeof def.execute>[0], pluginCtx))
            const output = typeof result === "string" ? result : result.output
            const metadata = typeof result === "string" ? {} : (result.metadata ?? {})
            const attachments = typeof result === "string" ? undefined : result.attachments
            const info = yield* agent.get(toolCtx.agent)
            const out = yield* truncate.output(output, {}, info)
            return {
              title: typeof result === "string" ? "" : (result.title ?? ""),
              output: out.truncated ? out.content : output,
              attachments,
              metadata: {
                ...metadata,
                truncated: out.truncated,
                ...(out.truncated && { outputPath: out.outputPath }),
              },
            }
          }).pipe(
            Effect.withSpan("Tool.execute", {
              attributes: {
                "tool.name": id,
                "session.id": toolCtx.sessionID,
                "message.id": toolCtx.messageID,
                ...(toolCtx.callID ? { "tool.call_id": toolCtx.callID } : {}),
              },
            }),
          ),
      }
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("ToolRegistry.state")(function* (ctx) {
        const custom: Tool.Def[] = []

        const dirs = yield* config.directories()
        // K5: each {tool,tools} file is a code origin; it loads iff mayRunFrom its path.
        const matches = dirs
          .flatMap((dir) =>
            Glob.scanSync("{tool,tools}/*.{js,ts}", { cwd: dir, absolute: true, dot: true, symlink: true }),
          )
          .filter((match) => {
            if (TrustGate.mayRunFrom(match)) return true
            TrustGate.warnDenied(match)
            return false
          })
        if (matches.length) yield* config.waitForDependencies()
        for (const match of matches) {
          const namespace = path.basename(match, path.extname(match))
          // `match` is an absolute filesystem path from `Glob.scanSync(..., { absolute: true })`.
          // Import it as `file://` so Node on Windows accepts the dynamic import.
          const mod = yield* Effect.promise(() => import(pathToFileURL(match).href))
          for (const [id, def] of Object.entries(mod)) {
            if (!isPluginTool(def)) continue
            custom.push(fromPlugin(id === "default" ? namespace : `${namespace}_${id}`, def, ctx.directory, ctx.worktree))
          }
        }

        const plugins = yield* plugin.list()
        for (const p of plugins) {
          for (const [id, def] of Object.entries(p.tool ?? {})) {
            custom.push(fromPlugin(id, def, ctx.directory, ctx.worktree))
          }
        }

        const cfg = yield* config.get()
        const questionEnabled = ["app", "cli", "desktop"].includes(flags.client) || flags.enableQuestionTool
        const peerEnabled = cfg.peer?.enabled === true
        const peerTools = peerEnabled
          ? yield* Effect.all({ send: Tool.init(peersend), receipt: Tool.init(peerreceipt), list: Tool.init(peerlist) })
          : undefined

        const tool = yield* Effect.all({
          invalid: Tool.init(invalid),
          shell: Tool.init(shell),
          read: Tool.init(read),
          viewimage: Tool.init(viewimage),
          glob: Tool.init(globtool),
          grep: Tool.init(greptool),
          edit: Tool.init(edit),
          write: Tool.init(writetool),
          task: Tool.init(task),
          fetch: Tool.init(webfetch),
          todo: Tool.init(todo),
          search: Tool.init(websearch),
          skill: Tool.init(skilltool),
          skillsearch: Tool.init(skillsearch),
          history: Tool.init(history),
          workflow: Tool.init(workflow),
          session: Tool.init(sessiontool),
          patch: Tool.init(patchtool),
          question: Tool.init(question),
          lsp: Tool.init(lsptool),
          plan: Tool.init(plan),
          plan_enter: Tool.init(planEnter),
          memory: Tool.init(memorytool),
          memory_status: Tool.init(memorystatustool),
          memory_dump: Tool.init(memorydump),
          memory_gc: Tool.init(memorygc),
          memory_add: Tool.init(memoryadd),
          memory_update: Tool.init(memoryupdate),
          memory_forget: Tool.init(memoryforget),
          memory_session: Tool.init(memorysessiontool),
          changedir: Tool.init(changedirtool),
          notebookedit: Tool.init(notebookedittool),
          supervisor: Tool.init(supervisorTool),
          cron: Tool.init(crontool),
          mcp_tool_search: Tool.init(mcpToolSearchTool),
          multiedit: Tool.init(multiedit),
          hashline_read: Tool.init(hashlineRead),
          hashline_edit: Tool.init(hashlineEdit),
          ...(codeModeTool ? { execute: Tool.init(codeModeTool) } : {}),
        })

        return {
          custom,
          builtin: [
            tool.invalid,
            ...(questionEnabled ? [tool.question] : []),
            tool.shell,
            tool.read,
            tool.viewimage,
            tool.glob,
            tool.grep,
            tool.edit,
            tool.write,
            tool.task,
            tool.fetch,
            tool.todo,
            tool.search,
            tool.skill,
            tool.skillsearch,
            tool.patch,
            tool.history,
            // Hordecode-own (MiMo 0.1.12 registers both always): a feature switched off keeps no tool either.
            ...(Flag.HORDECODE_EXPERIMENTAL_WORKFLOW_TOOL ? [tool.workflow] : []),
            tool.session,
            ...(tool.execute ? [tool.execute] : []),
            // Hordecode: opt-in hashline edit tools (HORDECODE_HASHLINE / features switch); list pattern of upstream registry.ts:247
            ...(flags.experimentalHashline ? [tool.hashline_read, tool.hashline_edit] : []),
            ...(flags.experimentalLspTool ? [tool.lsp] : []),
            // MiMo 0.1.12 packages/opencode/src/tool/registry.ts:261,294 registers plan_exit
            // unconditionally; Hordecode-only plan_enter stays behind OPENCODE_EXPERIMENTAL_PLAN_MODE.
            tool.plan,
            ...(flags.experimentalPlanMode && flags.client === "cli" ? [tool.plan_enter] : []),
            tool.memory,
            tool.memory_status,
            tool.memory_dump,
            tool.memory_gc,
            tool.memory_add,
            tool.memory_update,
            tool.memory_forget,
            tool.memory_session,
            tool.changedir,
            // Coordinator finding: the peer schemas cost request tokens, so they
            // exist only when the channel is enabled (default off, OD8).
            ...(peerTools ? [peerTools.list, peerTools.send, peerTools.receipt] : []),
            tool.notebookedit,
            tool.supervisor,
            ...(Flag.HORDECODE_EXPERIMENTAL_CRON ? [tool.cron] : []),
            tool.mcp_tool_search,
            tool.multiedit,
          ],
          task: tool.task,
          read: tool.read,
          supervisor: tool.supervisor,
        }
      }),
    )

    const all: Interface["all"] = Effect.fn("ToolRegistry.all")(function* () {
      const s = yield* InstanceState.get(state)
      return [...s.builtin, ...s.custom] as Tool.Def[]
    })

    const ids: Interface["ids"] = Effect.fn("ToolRegistry.ids")(function* () {
      return (yield* all()).map((tool) => tool.id)
    })

    const describeCodeMode = Effect.fn("ToolRegistry.describeCodeMode")(function* (input: {
      agent: Agent.Info
      permission?: PermissionV1.Ruleset
    }) {
      if (!codeMode) return
      const ruleset = Permission.merge(input.agent.permission, input.permission ?? [])
      const tools = Permission.visibleTools(yield* mcp.tools(), ruleset)
      if (Object.keys(tools).length === 0) return
      return codeMode.describeCatalog(tools, Object.keys(yield* mcp.clients()).map(McpCatalog.sanitize))
    })

    // Subagent catalog from MiMo 0.1.12 packages/opencode/src/tool/registry.ts:336-350,454.
    // Filter by "supervisor": the fork supervisor tool asks that permission before spawning.
    const describeSubagents = Effect.fn("ToolRegistry.describeSubagents")(function* (caller: Agent.Info) {
      const items = (yield* agent.list()).filter((item) => item.mode !== "primary" && !item.hidden)
      const filtered = items.filter(
        (item) => Permission.evaluate("supervisor", item.name, caller.permission).action !== "deny",
      )
      const list = filtered.toSorted((a, b) => a.name.localeCompare(b.name))
      return [
        "Available agent types and the tools they have access to:",
        list
          .map(
            (item) =>
              `- ${item.name}: ${item.description ?? "This subagent should only be called manually by the user."}`,
          )
          .join("\n"),
      ].join("\n")
    })

    const tools: Interface["tools"] = Effect.fn("ToolRegistry.tools")(function* (input) {
      const filtered = (yield* all()).filter((tool) => {
        if (tool.id === WebSearchTool.id) {
          return webSearchEnabled(input.providerID, { exa: flags.enableExa, parallel: flags.enableParallel })
        }

        const usePatch =
          input.modelID.includes("gpt-") && !input.modelID.includes("oss") && !input.modelID.includes("gpt-4")
        if (tool.id === ApplyPatchTool.id) return usePatch
        if (tool.id === EditTool.id || tool.id === WriteTool.id) return !usePatch
        if (tool.id === SessionTool.id) return hasSessionTool(input.agent)
        // Write/maintenance memory tools off subagent surface.
        if (!memoryToolAllowed(input.agent, tool.id)) return false

        return true
      })
      // MiMo 0.1.12 tool/registry.ts:387-392 applies the per-agent allowlist as its own
      // pass after the other filters; invalid and mcp_tool_search always stay.
      const allowlist = input.agent.toolAllowlist
      const allowed = allowlist
        ? filtered.filter((tool) => tool.id === "invalid" || tool.id === "mcp_tool_search" || allowlist.includes(tool.id))
        : filtered

      const codeModeDescription = allowed.some((tool) => tool.id === "execute")
        ? yield* describeCodeMode(input)
        : undefined
      const visible = allowed.filter((tool) => tool.id !== "execute" || codeModeDescription)
      const shellDescription = usesGPTToolset(input.modelID)
        ? yield* gptShellDescription(input.modelID)
        : undefined

      // Follows MiMo 0.1.12 packages/opencode/src/tool/registry.ts:431-432
      const cfg = yield* config.get()
      const resolveStyle = (toolId: string) => resolveInvocationStyle(cfg.tool, toolId)

      return yield* Effect.forEach(
        visible,
        Effect.fnUntraced(function* (tool: Tool.Def) {
          const output = {
            description: tool.id === ShellTool.id && shellDescription ? shellDescription : tool.description,
            parameters: tool.parameters,
            jsonSchema: tool.jsonSchema,
          }
          yield* plugin.trigger("tool.definition", { toolID: tool.id }, output)
          // Follows MiMo 0.1.12 packages/opencode/src/tool/registry.ts:443-464
          const style = resolveStyle(tool.id)
          const useShell = style === "shell" && tool.shell !== undefined
          if (style === "shell" && !tool.shell) warnShellFallbackOnce(tool.id)
          const effective = useShell ? shellWrap(tool) : tool
          const description = useShell ? tool.shell!.description : output.description
          const jsonSchema = useShell
            ? ToolJsonSchema.fromSchema(effective.parameters as Schema.Top)
            : output.parameters === tool.parameters || output.jsonSchema !== tool.jsonSchema
              ? output.jsonSchema
              : undefined
          return {
            id: tool.id,
            description: [
              description,
              tool.id === "execute" ? codeModeDescription : undefined,
              tool.id === SupervisorTool.id ? yield* describeSubagents(input.agent) : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
            parameters: useShell ? effective.parameters : output.parameters,
            jsonSchema,
            execute: effective.execute,
            formatValidationError: effective.formatValidationError,
          }
        }),
        { concurrency: "unbounded" },
      )
    })

    const named: Interface["named"] = Effect.fn("ToolRegistry.named")(function* () {
      const s = yield* InstanceState.get(state)
      return { task: s.task, read: s.read, supervisor: s.supervisor }
    })

    const reload: Interface["reload"] = Effect.fn("ToolRegistry.reload")(function* () {
      yield* skill.reload()
      yield* plugin.reloadFileHooks()
      yield* InstanceState.invalidate(state)
    })

    return Service.of({ ids, all, named, tools, reload })
  }),
)

function isZodType(value: unknown): value is z.ZodType {
  return typeof value === "object" && value !== null && "_zod" in value
}

function isPluginTool(value: unknown): value is ToolDefinition {
  return typeof value === "object" && value !== null && "args" in value && "description" in value && "execute" in value
}

function isJsonSchemaDefinition(value: unknown): value is JSONSchema7Definition {
  return typeof value === "boolean" || (typeof value === "object" && value !== null && !Array.isArray(value))
}

function legacyJsonSchema(entries: [string, unknown][]): JSONSchema7 {
  const properties = Object.fromEntries(
    entries.filter((entry): entry is [string, JSONSchema7Definition] => isJsonSchemaDefinition(entry[1])),
  )
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
  }
}

function zodJsonSchema(schema: z.ZodType): JSONSchema7 {
  const result = normalizeZodJsonSchema(z.toJSONSchema(schema, { io: "input", metadata: zodMetadataRegistry(schema) }))
  if (!isJsonSchemaObject(result)) throw new Error("plugin tool Zod schema produced a non-object JSON Schema")
  const { $defs, ...rest } = result
  return (
    $defs && isJsonSchemaObject($defs) ? { ...rest, definitions: $defs as JSONSchema7["definitions"] } : rest
  ) as JSONSchema7
}

function zodMetadataRegistry(schema: z.ZodType) {
  const registry = z.registry<Record<string, unknown>>()
  const seen = new WeakSet<object>()
  const collect = (value: unknown) => {
    if (typeof value !== "object" || value === null) return
    if (seen.has(value)) return
    seen.add(value)

    if (isZodType(value)) {
      const metadata = typeof value.meta === "function" ? value.meta() : undefined
      const description = typeof value.description === "string" ? value.description : undefined
      const merged = {
        ...(metadata && typeof metadata === "object" ? metadata : {}),
        ...(description ? { description } : {}),
      }
      if (Object.keys(merged).length) registry.add(value, merged)
      collect(value._zod.def)
      return
    }

    for (const item of Object.values(value)) collect(item)
  }
  collect(schema)
  return registry
}

function normalizeZodJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => normalizeZodJsonSchema(item))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry) =>
        (entry[0] === "exclusiveMaximum" || entry[0] === "exclusiveMinimum") && typeof entry[1] === "boolean"
          ? false
          : true,
      )
      .map(([key, item]) => [key, normalizeZodJsonSchema(item)]),
  )
}

function isJsonSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const HistoryNode = makeGlobalNode({ service: History.Service, layer: History.layer, deps: [Config.node] })
const SchedulerNode = makeGlobalNode({ service: Scheduler, layer: defaultLayer, deps: [] })
export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [
    HistoryNode,
    SupervisorRegistryNode,
    BusNode,
    MemoryNode,
    SupervisorWaiterNode,
    TaskRegistryNode,
    InboxNode,
    SchedulerNode,
    Config.node,
    Plugin.node,
    Question.node,
    Todo.node,
    Agent.node,
    Skill.node,
    Session.node,
    SessionCheckpointNode,
    Worktree.node,
    BackgroundJob.node,
    Provider.node,
    LSP.node,
    Instruction.node,
    FSUtil.node,
    EffectFlock.node,
    EventV2Bridge.node,
    httpClient,
    CrossSpawnSpawner.node,
    Format.node,
    Truncate.node,
    RuntimeFlags.node,
    MCP.node,
    Database.node,
    PeerMessage.node,
    Ripgrep.node,
    Git.node,
  ],
})

export * as ToolRegistry from "./registry"
