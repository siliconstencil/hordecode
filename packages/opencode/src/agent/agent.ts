import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Provider } from "@/provider/provider"
import { SessionID } from "@/session/schema"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Flag } from "@opencode-ai/core/flag/flag"
import PROMPT_DREAM from "@opencode-ai/agent/prompt/dream.txt"
import PROMPT_DISTILL from "@opencode-ai/agent/prompt/distill.txt"
import PROMPT_ORCHESTRATOR from "@opencode-ai/core/session/prompt/orchestrator"

import { generateObject, streamObject, type ModelMessage } from "ai"
import { Truncate } from "@/tool/truncate"
import { usesGPTToolset } from "@/tool/gpt"
import { Auth } from "../auth"
import { ProviderTransform } from "@/provider/transform"

import PROMPT_GENERATE from "./generate.txt"
import { DREAM_DISTILL_TOOLS } from "./dream-distill-tools"

// MiMo 0.1.12 packages/opencode/src/agent/agent.ts:400-411,439-450 toolAllowlist ceiling.
const DREAM_DISTILL_ALLOWLIST = [
  "read",
  "write",
  "edit",
  "apply_patch",
  "view_image",
  "glob",
  "grep",
  "memory",
  "bash",
  "exec",
]
// general.txt and explore.txt mirror MiMo 0.1.12
// packages/opencode/src/agent/prompt/{general,explore}.txt; general.txt keeps
// the MiMo 0.1.11 delegation line and the Hordecode product name.
// compaction.txt mirrors MiMo 0.1.12 compaction.txt with the runtime
// <prior-summary> tag (core/src/session/compaction.ts:322).
import PROMPT_GENERAL from "./prompt/general.txt"
import PROMPT_GENERATE_GPT from "./prompt/generate-gpt.txt"
import PROMPT_COMPACTION from "./prompt/compaction.txt"
import PROMPT_EXPLORE from "./prompt/explore.txt"
import PROMPT_SUMMARY from "./prompt/summary.txt"
import PROMPT_TITLE from "./prompt/title.txt"
import { Permission } from "@/permission"
import { ProtectedPath } from "@/permission/protected-path"
// F7: installed skill write lock rides in the same last-applied hard-rule slot.
import { InstalledSkill } from "@/permission/installed-skill"
import { mergeDeep, pipe, sortBy, values } from "remeda"
import { Global } from "@opencode-ai/core/global"
import path from "path"
import { Plugin } from "@/plugin"
import { Skill } from "../skill"
import { Effect, Context, Layer, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import * as Option from "effect/Option"
import * as OtelTracer from "@effect/opentelemetry/Tracer"
import { AbsolutePath, type DeepMutable } from "@opencode-ai/core/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { LocationServiceMap } from "@opencode-ai/core/location-services"
import { locationServiceMapLayer } from "../project/config-plugin-gate"
import { Reference } from "@opencode-ai/core/reference"
import { Location } from "@opencode-ai/core/location"
import { PluginV2 } from "@opencode-ai/core/plugin"

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  mode: Schema.Literals(["subagent", "primary", "all"]),
  native: Schema.optional(Schema.Boolean),
  hidden: Schema.optional(Schema.Boolean),
  topP: Schema.optional(Schema.Finite),
  temperature: Schema.optional(Schema.Finite),
  color: Schema.optional(Schema.String),
  permission: PermissionV1.Ruleset,
  // Non-overridable rules re-appended AFTER the user/session permissions during
  // runtime evaluation (see runtimePermission). Use for agent invariants that
  // config must not be able to relax — e.g. plan mode's edit/write block.
  hardPermission: Schema.optional(PermissionV1.Ruleset),
  model: Schema.optional(
    Schema.Struct({
      modelID: ModelV2.ID,
      providerID: ProviderV2.ID,
    }),
  ),
  // Model group name (config `model_groups`) when the agent's `model` is not provider/model.
  // `model` then carries the group default; session/prompt.ts resolves the group per turn.
  modelRef: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  completionGate: Schema.optional(Schema.Boolean),
  options: Schema.Record(Schema.String, Schema.Unknown),
  steps: Schema.optional(Schema.Finite),
  // MiMo 0.1.12 agent/agent.ts:61. When set, only these tool ids reach the agent
  // (tool/registry.ts and session/tools.ts filter on it).
  toolAllowlist: Schema.optional(Schema.Array(Schema.String)),
  // Mode-specific skill pipeline namespace. When set, the session prompt
  // injection loads skills from this pipeline's bundle (e.g. "harness" loads
  // harness:*, "research" loads research:*).
  skillPipeline: Schema.optional(Schema.String),
}).annotate({ identifier: "Agent" })
export type Info = DeepMutable<Schema.Schema.Type<typeof Info>>

const GeneratedAgent = Schema.Struct({
  identifier: Schema.String,
  whenToUse: Schema.String,
  systemPrompt: Schema.String,
})

export interface Interface {
  readonly get: (agent: string) => Effect.Effect<Info>
  readonly list: () => Effect.Effect<Info[]>
  readonly defaultInfo: () => Effect.Effect<Info>
  readonly defaultAgent: () => Effect.Effect<string>
  readonly generate: (input: {
    description: string
    model?: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
  }) => Effect.Effect<
    {
      identifier: string
      whenToUse: string
      systemPrompt: string
    },
    Provider.DefaultModelError
  >
}

type State = Omit<Interface, "generate">

export class Service extends Context.Service<Service, Interface>()("@opencode/Agent") {}

export const use = serviceUse(Service)

// Merge an agent's permission with the user/session ruleset, then re-append the
// agent's hardPermission so those invariants win over any allow rule a user or
// session approval could introduce. Every permission-evaluation site routes
// through this — there is no per-agent name special-casing.
export function runtimePermission(agent: Info, permission?: PermissionV1.Ruleset): PermissionV1.Ruleset {
  // F7: InstalledSkill.ruleset is last so no user or session allow can relax it.
  return Permission.merge(
    agent.permission ?? [],
    permission ?? [],
    agent.hardPermission ?? [],
    ProtectedPath.ruleset(),
    InstalledSkill.ruleset(),
  )
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const auth = yield* Auth.Service
    const plugin = yield* Plugin.Service
    const skill = yield* Skill.Service
    const provider = yield* Provider.Service
    const locations = yield* LocationServiceMap.Service
    const flags = yield* RuntimeFlags.Service

    const state = yield* InstanceState.make<State>(
      Effect.fn("Agent.state")(function* (ctx) {
        const cfg = yield* config.get()
        const skillDirs = yield* skill.dirs()
        const referenceDirs = Object.keys(cfg.references ?? cfg.reference ?? {}).length
          ? yield* Effect.gen(function* () {
              yield* (yield* PluginV2.Service).wait(PluginV2.ID.make("core/config-reference"))
              const reference = yield* Reference.Service
              yield* reference.reload()
              return (yield* reference.list()).map((item) => item.path)
            }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(ctx.directory) }))))
          : []
        const whitelistedDirs = [
          Truncate.GLOB,
          path.join(Global.Path.tmp, "*"),
          ...skillDirs.map((dir) => path.join(dir, "*")),
          ...referenceDirs.map((dir) => path.join(dir, "*")),
        ]
        const readonlyExternalDirectory = {
          "*": "ask",
          ...Object.fromEntries(whitelistedDirs.map((dir) => [dir, "allow"])),
        } satisfies Record<string, "allow" | "ask" | "deny">

        const defaults = Permission.fromConfig({
          "*": "allow",
          doom_loop: "ask",
          // Pipeline skills are listed and loadable only in the agent that runs the pipeline; the harness and
          // research agents allow their own namespace below. Mirrors MiMo Code v0.1.11
          // packages/opencode/src/agent/agent.ts:112-115 ("compose:*": "deny").
          skill: {
            "*": "allow",
            "harness:*": "deny",
            "research:*": "deny",
          },
          external_directory: {
            "*": "ask",
            ...Object.fromEntries(whitelistedDirs.map((dir) => [dir, "allow"])),
          },
          question: "deny",
          plan_enter: "deny",
          plan_exit: "deny",
          // mirrors github.com/github/gitignore Node.gitignore pattern for .env files
          read: {
            "*": "allow",
            "*.env": "ask",
            "*.env.*": "ask",
            "*.env.example": "allow",
          },
        })

        const user = Permission.fromConfig(cfg.permission ?? {})

        // The read-only roots /distill needs to inventory the assets the
        // product already loads. Derived from the loaders themselves
        // (Skill.dirs + Config.directories), not a hand-maintained list. MiMo
        // v0.1.16 packages/cli/src/agent/agent.ts:462-479 re-allows the skill
        // dirs for every agent; here only distill inventories. Writes stay behind
        // assertAgentWriteSandbox (packages/core/src/tool/memory-path-guard.ts).
        const configAssetSubdirs = [
          "agent",
          "agents",
          "command",
          "commands",
          "skill",
          "skills",
          "plugin",
          "plugins",
          "mode",
          "modes",
        ]
        const externalSkillRoots = [
          ...(!flags.disableExternalSkills && !flags.disableClaudeCodeSkills
            ? [path.join(Global.Path.home, ".claude", "skills")]
            : []),
          ...(!flags.disableExternalSkills ? [path.join(Global.Path.home, ".agents", "skills")] : []),
        ]
        const skillPathRoots = (cfg.skills?.paths ?? []).map((item) => {
          const expanded = item.startsWith("~/") ? path.join(Global.Path.home, item.slice(2)) : item
          return path.isAbsolute(expanded) ? expanded : path.join(ctx.directory, expanded)
        })
        const assetReadDirs = [
          ...new Set([
            ...skillDirs,
            ...externalSkillRoots,
            ...skillPathRoots,
            ...(yield* config.directories()).flatMap((dir) => configAssetSubdirs.map((sub) => path.join(dir, sub))),
            ...(Flag.HORDECODE_DISABLE_CLAUDE_CODE_COMMANDS
              ? []
              : [
                  path.join(Global.Path.home, ".claude", "command"),
                  path.join(Global.Path.home, ".claude", "commands"),
                ]),
          ]),
        ]

        // G2X: one ruleset for both system agents, built from the shared tool
        // list. The release gate imports the same constant. MiMo 0.1.11
        // packages/opencode/src/agent/agent.ts:374-416 has the same block inline.
        const dreamDistillRules: PermissionV1.Ruleset = [
          { permission: "*", pattern: "*", action: "deny" },
          ...DREAM_DISTILL_TOOLS.map((tool) => ({ permission: tool, pattern: "*", action: "allow" as const })),
          { permission: "external_directory", pattern: path.join(Global.Path.data, "memory"), action: "allow" },
          {
            permission: "external_directory",
            pattern: path.join(Global.Path.data, "memory", "*"),
            action: "allow",
          },
        ]

        // Distill reads the load directories; dream keeps the narrower
        // memory-only ruleset because its prompt sends packaging to /distill.
        const distillRules: PermissionV1.Ruleset = [
          ...dreamDistillRules,
          ...assetReadDirs.flatMap((dir) => [
            { permission: "external_directory", pattern: dir, action: "allow" as const },
            { permission: "external_directory", pattern: path.join(dir, "*"), action: "allow" as const },
          ]),
        ]

        const agents: Record<string, Info> = {
          build: {
            name: "build",
            description: "The default agent. Executes tools based on configured permissions.",
            options: {},
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                question: "allow",
                plan_enter: "allow",
              }),
              user,
            ),
            // Optional role colour (hordecode theme key): build writes and runs code = green.
            color: "agentBuild",
            mode: "primary",
            native: true,
          },
          plan: {
            name: "plan",
            description: "Plan mode. Disallows all edit tools.",
            options: {},
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                question: "allow",
                plan_exit: "allow",
                task: {
                  general: "deny",
                },
                external_directory: {
                  [path.join(Global.Path.data, "plans", "*")]: "allow",
                },
              }),
              user,
            ),
            // Plan mode's one hard invariant: writes to non-plan files are
            // blocked and user/session config must NOT be able to relax it.
            // Re-appended after the user merge by runtimePermission so it always
            // wins. (Every write tool — write/edit/multiedit/apply_patch/
            // notebook_edit — funnels through ctx.ask({ permission: "edit" }),
            // so this single rule governs all file writes.) Deliberately scoped
            // to edit only: bash/change_directory/workflow are left to the
            // model's own read-only discipline + plan prompt, matching the
            // project's "trust the model, permission layer is a backstop"
            // stance. The "*":"deny" carries a non-"*" allow exception, so the
            // edit tool stays in the schema (no tool-list mutation on mode
            // switch).
            hardPermission: Permission.fromConfig({
              edit: {
                "*": "deny",
                [path.join(".hordecode", "plans", "*.md")]: "allow",
                [path.join(".opencode", "plans", "*.md")]: "allow",
                [path.relative(ctx.worktree, path.join(Global.Path.data, path.join("plans", "*.md")))]: "allow",
                [path.relative(ctx.directory, path.join(Global.Path.data, path.join("plans", "*.md")))]: "allow",
              },
            }),
            // plan thinks first, read-only = amber (optional hordecode theme key).
            color: "agentPlan",
            mode: "primary",
            native: true,
          },
          harness: {
            name: "harness",
            description: "Harness mode. Orchestrates workflows with built-in harness skills.",
            options: {},
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                question: "allow",
                skill: { "harness:*": "allow" },
              }),
              user,
            ),
            skillPipeline: "harness",
            // Theme key, not MiMo v0.1.11 agent.ts:213 hex: follows the active theme (hordecode: brand red).
            color: "primary",
            mode: "primary",
            native: true,
          },
          research: {
            name: "research",
            description: "Research mode. Orchestrates research workflows with built-in research skills.",
            options: {},
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                question: "allow",
                skill: { "research:*": "allow" },
              }),
              user,
            ),
            skillPipeline: "research",
            // Optional role colour (hordecode theme key): research finds and reads sources = blue.
            color: "agentResearch",
            mode: "primary",
            native: true,
          },
          general: {
            name: "general",
            description:
              "Full-capability general-purpose subagent for autonomous read/write work, including investigation, implementation, debugging, testing, and multi-step delivery. It inherits the parent's available tool surface and can complete a delegated task end to end.",
            permission: Permission.merge(defaults, user),
            options: {},
            mode: "subagent",
            prompt: PROMPT_GENERAL,
            completionGate: true,
            native: true,
          },
          explore: {
            name: "explore",
            // Note promises memory to explore; MiMo 0.1.12 packages/opencode/src/agent/agent.ts:266-337 lacks it.
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                "*": "deny",
                grep: "allow",
                glob: "allow",
                list: "allow",
                bash: "allow",
                webfetch: "allow",
                websearch: "allow",
                read: "allow",
                memory: "allow",
                external_directory: readonlyExternalDirectory,
              }),
              user,
            ),
            description: `Fast agent specialized for exploring codebases. Use this when you need to quickly find files by patterns (eg. "src/components/**/*.tsx"), search code for keywords (eg. "API endpoints"), or answer questions about the codebase (eg. "how do API endpoints work?"). When calling this agent, specify the desired thoroughness level: "quick" for basic searches, "medium" for moderate exploration, or "very thorough" for comprehensive analysis across multiple locations and naming conventions.`,
            prompt: PROMPT_EXPLORE,
            options: {},
            mode: "subagent",
            native: true,
          },
          compaction: {
            name: "compaction",
            mode: "subagent",
            native: true,
            hidden: true,
            prompt: PROMPT_COMPACTION,
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                "*": "deny",
              }),
              user,
            ),
            // MiMo 0.1.12 packages/opencode/src/agent/agent.ts:342 empty toolAllowlist ceiling.
            toolAllowlist: [],
            options: {},
          },
          title: {
            name: "title",
            mode: "subagent",
            options: {},
            native: true,
            hidden: true,
            temperature: 0.5,
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                "*": "deny",
              }),
              user,
            ),
            // MiMo 0.1.12 packages/opencode/src/agent/agent.ts:310 empty toolAllowlist ceiling.
            toolAllowlist: [],
            prompt: PROMPT_TITLE,
          },
          // Max mode is experimental and opt-in: only registered when
          // `experimental.maxMode` is configured. Keeps the agent list and switcher
          // from offering an agent that would run the plain single-candidate path.
          ...(cfg.experimental?.maxMode
            ? {
                max: {
                  name: "max",
                  description: "Max mode (experimental). Runs N parallel candidates and executes the best one.",
                  mode: "primary" as const,
                  native: true,
                  hidden: false,
                  // Experimental and risky: optional hordecode role key (orange-red, hotter than harness).
                  color: "agentMax",
                  options: {},
                  permission: Permission.merge(
                    defaults,
                    Permission.fromConfig({
                      question: "allow",
                    }),
                    user,
                  ),
                },
              }
            : {}),
          summary: {
            name: "summary",
            mode: "subagent",
            options: {},
            native: true,
            hidden: true,
            permission: Permission.merge(
              defaults,
              Permission.fromConfig({
                "*": "deny",
              }),
              user,
            ),
            // MiMo 0.1.12 packages/opencode/src/agent/agent.ts:326 empty toolAllowlist ceiling.
            toolAllowlist: [],
            prompt: PROMPT_SUMMARY,
          },
          // Personas built inline, not via agent-package factory functions,
          // because agent-package factories use Permission from @opencode-ai/core/permission
          // while opencode uses its own local @/permission module. Using the factories
          // would require opencode to talk to core's Permission module, creating a
          // dependency that boot-time module resolution cannot satisfy.)
          dream: {
            name: "dream",
            mode: "subagent",
            options: {},
            native: true,
            hidden: true,
            // MiMo 0.1.12 packages/opencode/src/agent/agent.ts:400-411 ceiling; keeps bash allowed.
            toolAllowlist: DREAM_DISTILL_ALLOWLIST,
            prompt: PROMPT_DREAM,
            permission: Permission.merge(defaults, dreamDistillRules, user),
          },
          distill: {
            name: "distill",
            mode: "subagent",
            options: {},
            native: true,
            hidden: true,
            // MiMo 0.1.12 packages/opencode/src/agent/agent.ts:439-450 ceiling; keeps bash allowed.
            toolAllowlist: DREAM_DISTILL_ALLOWLIST,
            prompt: PROMPT_DISTILL,
            permission: Permission.merge(defaults, distillRules, user),
          },
          "checkpoint-writer": {
            name: "checkpoint-writer",
            mode: "subagent",
            options: {},
            native: true,
            hidden: true,
            // opencode's agent registry is the one that wins at runtime (per the
            // Core<->opencode DI-tag gate; both share `@opencode/Agent`). core's
            // twin already registers this entry (packages/agent/src/agent.ts),
            // but without it here, spawning checkpoint-writer at runtime fails
            // with `Agent not found: "checkpoint-writer"` (/ live
            // regression). No `prompt` field — fork captures the parent's full
            // LLM request prefix into a frozen ForkContext at spawn time
            // (tryStartCheckpointWriter), so the writer reads from that snapshot
            // instead of recomputing from this agent's identity. Permission
            // inherits `defaults` (+ user) only; runtime write authority is
            // bounded by the supervisor.tools whitelist set in
            // tryStartCheckpointWriter and the memory-path-guard, so inheriting
            // `defaults` over-grants nothing in practice.
            permission: Permission.merge(defaults, user),
          },
          ...(Flag.HORDECODE_EXPERIMENTAL_ORCHESTRATOR
            ? {
                orchestrator: {
                  name: "orchestrator",
                  color: "secondary",
                  description:
                    "Orchestrator mode. A general-purpose coordinator that accomplishes goals by delegating work to child sessions; use the `session` tool to create/switch/list/cancel children running in their own mode and model.",
                  prompt: PROMPT_ORCHESTRATOR,
                  options: {},
                  permission: Permission.merge(
                    defaults,
                    Permission.fromConfig({
                      question: "allow",
                    }),
                    user,
                  ),
                  mode: "primary",
                  native: true,
                },
              }
            : {}),
        }

        for (const [key, value] of Object.entries(cfg.agent ?? {})) {
          if (value.disable) {
            delete agents[key]
            continue
          }
          let item = agents[key]
          if (!item)
            item = agents[key] = {
              name: key,
              mode: "all",
              permission: Permission.merge(defaults, user),
              options: {},
              native: false,
            }
          if (value.model) {
            // Fork: a non-"/" value is a model group name. Citations: MiMo
            // packages/opencode/src/agent/agent.ts:468-470; fork twin packages/agent/src/agent.ts:450-452.
            if (value.model.includes("/")) {
              item.model = Provider.parseModel(value.model)
              item.modelRef = undefined
            } else {
              const group = cfg.model_groups?.[value.model]
              item.modelRef = value.model
              item.model = group ? Provider.parseModel(typeof group === "string" ? group : group.default) : undefined
            }
          }
          item.variant = value.variant ?? item.variant
          item.prompt = value.prompt ?? item.prompt
          item.description = value.description ?? item.description
          item.temperature = value.temperature ?? item.temperature
          item.topP = value.top_p ?? item.topP
          item.mode = value.mode ?? item.mode
          item.color = value.color ?? item.color
          item.hidden = value.hidden ?? item.hidden
          item.name = value.name ?? item.name
          item.steps = value.steps ?? item.steps
          // MiMo 0.1.12 agent/agent.ts:482.
          item.toolAllowlist = value.tool_allowlist ?? item.toolAllowlist
          item.options = mergeDeep(item.options, value.options ?? {})
          item.permission = Permission.merge(item.permission, Permission.fromConfig(value.permission ?? {}))
        }

        // Hordecode-own: deny and ask rules of an untrusted project, on top of everything the user allows.
        for (const [name, agent] of Object.entries(agents))
          agent.permission = Permission.merge(agent.permission, Permission.floorRules(cfg.permission_floors ?? [], name))

        // Ensure Truncate.GLOB is allowed unless explicitly configured
        for (const name in agents) {
          const agent = agents[name]
          const explicit = agent.permission.some((r) => {
            if (r.permission !== "external_directory") return false
            if (r.action !== "deny") return false
            return r.pattern === Truncate.GLOB
          })
          if (explicit) continue

          agents[name].permission = Permission.merge(
            agents[name].permission,
            Permission.fromConfig({ external_directory: { [Truncate.GLOB]: "allow" } }),
          )
        }

        const get = Effect.fnUntraced(function* (agent: string) {
          return agents[agent]
        })

        const list = Effect.fnUntraced(function* () {
          const cfg = yield* config.get()
          return pipe(
            agents,
            values(),
            sortBy(
              [(x) => (cfg.default_agent ? x.name === cfg.default_agent : x.name === "build"), "desc"],
              [(x) => x.name === "orchestrator", "desc"],
              [(x) => x.name, "asc"],
            ),
          )
        })

        const defaultInfo = Effect.fnUntraced(function* () {
          const c = yield* config.get()
          if (c.default_agent) {
            const agent = agents[c.default_agent]
            if (!agent) throw new Error(`default agent "${c.default_agent}" not found`)
            if (agent.mode === "subagent") throw new Error(`default agent "${c.default_agent}" is a subagent`)
            if (agent.hidden === true) throw new Error(`default agent "${c.default_agent}" is hidden`)
            return agent
          }
          const visible = Object.values(agents).find((a) => a.mode !== "subagent" && a.hidden !== true)
          if (!visible) throw new Error("no primary visible agent found")
          return visible
        })

        const defaultAgent = Effect.fnUntraced(function* () {
          return (yield* defaultInfo()).name
        })

        return {
          get,
          list,
          defaultInfo,
          defaultAgent,
        } satisfies State
      }),
    )

    return Service.of({
      get: Effect.fn("Agent.get")(function* (agent: string) {
        return yield* InstanceState.useEffect(state, (s) => s.get(agent))
      }),
      list: Effect.fn("Agent.list")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.list())
      }),
      defaultInfo: Effect.fn("Agent.defaultInfo")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.defaultInfo())
      }),
      defaultAgent: Effect.fn("Agent.defaultAgent")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.defaultAgent())
      }),
      generate: Effect.fn("Agent.generate")(function* (input: {
        description: string
        model?: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
      }) {
        const cfg = yield* config.get()
        const model = input.model ?? (yield* provider.defaultModel())
        const resolved = yield* provider.getModel(model.providerID, model.modelID)
        const language = yield* provider.getLanguage(resolved)
        const tracer = cfg.experimental?.openTelemetry
          ? Option.getOrUndefined(yield* Effect.serviceOption(OtelTracer.OtelTracer))
          : undefined

        const system = [PROMPT_GENERATE, ...(usesGPTToolset(resolved.id) ? [PROMPT_GENERATE_GPT] : [])]
        yield* plugin.trigger("experimental.chat.system.transform", { model: resolved }, { system })
        const existing = yield* InstanceState.useEffect(state, (s) => s.list())

        // TODO: clean this up so provider specific logic doesnt bleed over
        const authInfo = yield* auth.get(model.providerID).pipe(Effect.orDie)
        const isOpenaiOauth = model.providerID === "openai" && authInfo?.type === "oauth"

        const routingID = SessionID.descending()
        const params = {
          experimental_telemetry: {
            isEnabled: cfg.experimental?.openTelemetry,
            // Hordecode: prompt and output text are exported only with experimental.openTelemetryContent; upstream agent/agent.ts:389-390 records them by default.
            recordInputs: cfg.experimental?.openTelemetryContent === true,
            recordOutputs: cfg.experimental?.openTelemetryContent === true,
            tracer,
            metadata: {
              userId: cfg.username ?? "unknown",
            },
          },
          temperature: 0.3,
          // Our own system messages; unset, ai 6.0.259 (index.mjs:2242) warns on the console.
          allowSystemInMessages: true,
          // As a chat request sends them (session/llm/request.ts): OpenCode Go refuses a request without a session, and
          // this one has none, so the call gets an id of its own.
          headers: {
            "x-opencode-session-id": routingID,
            "x-opencode-session": routingID,
            "User-Agent": `hordecode/${InstallationVersion}`,
          },
          messages: [
            ...(isOpenaiOauth
              ? []
              : system.map(
                  (item): ModelMessage => ({
                    role: "system",
                    content: item,
                  }),
                )),
            {
              role: "user",
              content: `Create an agent configuration based on this request: "${input.description}".\n\nIMPORTANT: The following identifiers already exist and must NOT be used: ${existing.map((i) => i.name).join(", ")}\n  Return ONLY the JSON object, no other text, do not wrap in backticks`,
            },
          ],
          model: language,
          schema: Object.assign(
            Schema.toStandardSchemaV1(GeneratedAgent),
            Schema.toStandardJSONSchemaV1(GeneratedAgent),
          ),
        } satisfies Parameters<typeof generateObject>[0]

        if (isOpenaiOauth) {
          return yield* Effect.promise(async () => {
            const result = streamObject({
              ...params,
              providerOptions: ProviderTransform.providerOptions(resolved, {
                instructions: system.join("\n"),
                store: false,
              }),
              onError: () => {},
            })
            for await (const part of result.fullStream) {
              if (part.type === "error") throw part.error
            }
            return result.object
          })
        }

        return yield* Effect.promise(() => generateObject(params).then((r) => r.object))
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
  deps: [Config.node, Auth.node, Plugin.node, Skill.node, Provider.node, RuntimeFlags.node, locationServiceMapNode],
})

export * as Agent from "./agent"
