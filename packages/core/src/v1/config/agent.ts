export * as ConfigAgentV1 from "./agent"

import { Schema, SchemaGetter } from "effect"
import { PositiveInt } from "../../schema"
import { ConfigPermissionV1 } from "./permission"

const Color = Schema.Union([
  Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  Schema.Literals(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
])

const AgentSchema = Schema.StructWithRest(
  Schema.Struct({
    model: Schema.optional(Schema.String),
    variant: Schema.optional(Schema.String).annotate({
      description: "Default model variant for this agent (applies only when using the agent's configured model).",
    }),
    temperature: Schema.optional(Schema.Finite),
    top_p: Schema.optional(Schema.Finite),
    prompt: Schema.optional(Schema.String),
    tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
      description: "@deprecated Use 'permission' field instead",
    }),
    disable: Schema.optional(Schema.Boolean),
    description: Schema.optional(Schema.String).annotate({ description: "Description of when to use the agent" }),
    mode: Schema.optional(Schema.Literals(["subagent", "primary", "all"])),
    hidden: Schema.optional(Schema.Boolean).annotate({
      description: "Hide this subagent from the @ autocomplete menu (default: false, only applies to mode: subagent)",
    }),
    options: Schema.optional(Schema.Record(Schema.String, Schema.Any)),
    color: Schema.optional(Color).annotate({
      description: "Hex color code (e.g., #FF5733) or theme color (e.g., primary)",
    }),
    steps: Schema.optional(PositiveInt).annotate({
      description: "Maximum number of agentic iterations before forcing text-only response",
    }),
    maxSteps: Schema.optional(PositiveInt).annotate({ description: "@deprecated Use 'steps' field instead." }),
    permission: Schema.optional(ConfigPermissionV1.Info),
    // MiMo 0.1.12 config/agent.ts:59-61. Was only in the unmounted twin
    // core/src/config/agent.ts, so the key fell into `options` and reached the provider.
    tool_allowlist: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
      description: "Optional list of tool IDs allowed for this agent. When set, only these tools are available.",
    }),
  }),
  [Schema.Record(Schema.String, Schema.Any)],
)

export const KNOWN_KEYS: ReadonlySet<string> = new Set([
  "name",
  "model",
  "variant",
  "prompt",
  "description",
  "temperature",
  "top_p",
  "mode",
  "hidden",
  "color",
  "steps",
  "maxSteps",
  "options",
  "permission",
  "disable",
  "tools",
  "tool_allowlist",
])

// Legacy `tools` -> permission mapping. write/edit/patch/multiedit collapse onto `edit`;
// `task` gates both the task tool and the spawning supervisor tool. Callers merge an
// explicit `permission` map on top so it wins over `tools`.
export const toolsToPermission = (tools: Record<string, boolean> | undefined): ConfigPermissionV1.Info => {
  const permission: ConfigPermissionV1.Info = {}
  for (const [tool, enabled] of Object.entries(tools ?? {})) {
    const action: ConfigPermissionV1.Action = enabled ? "allow" : "deny"
    // MiMo 0.1.11/0.1.12 config/agent.ts:104-109 routes multiedit to edit and task to the spawning
    // tool's permission; upstream core/src/v1/config/agent.ts:71 maps only write, edit and patch.
    if (tool === "write" || tool === "edit" || tool === "patch" || tool === "multiedit") {
      permission.edit = action
      continue
    }
    if (tool === "task") {
      permission.task = action
      permission.supervisor = action
      continue
    }
    permission[tool] = action
  }
  return permission
}

const normalize = (agent: Schema.Schema.Type<typeof AgentSchema>): Schema.Schema.Type<typeof AgentSchema> => {
  const options: Record<string, unknown> = { ...agent.options }
  for (const [key, value] of Object.entries(agent)) {
    if (!KNOWN_KEYS.has(key)) options[key] = value
  }

  const permission = toolsToPermission(agent.tools)
  globalThis.Object.assign(permission, agent.permission)

  const steps = agent.steps ?? agent.maxSteps
  return { ...agent, options, permission, ...(steps !== undefined ? { steps } : {}) }
}

export const Info = AgentSchema.pipe(
  Schema.decodeTo(AgentSchema, {
    decode: SchemaGetter.transform(normalize),
    encode: SchemaGetter.passthrough({ strict: false }),
  }),
).annotate({ identifier: "AgentConfig" })
export type Info = Schema.Schema.Type<typeof Info>
