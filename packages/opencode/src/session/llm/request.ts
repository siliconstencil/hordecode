import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import type { Auth } from "@/auth"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceState } from "@/effect/instance-state"
import { Permission } from "@/permission"
import { Agent } from "@/agent/agent"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { SystemPrompt } from "../system"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Effect, Record } from "effect"
import { createHash } from "node:crypto"
import { jsonSchema, tool as aiTool, type ModelMessage, type Tool } from "ai"
import type { Plugin } from "@/plugin"
import { mergeDeep } from "remeda"

// FORK_DELTA: upstream opencode 1.19.6 packages/opencode/src/session/llm/request.ts:17 sends
// opencode/<v> to every provider. Hordecode sends its own identity to all providers, including
// opencode.ai (Console and Go), after a live Go probe accepted hordecode/0.1.6.
const USER_AGENT = `hordecode/${InstallationVersion}`

type PrepareInput = {
  readonly user: SessionV1.User
  readonly sessionID: string
  readonly parentSessionID?: string
  readonly model: Provider.Model
  readonly agent: Agent.Info
  readonly permission?: PermissionV1.Ruleset
  readonly system: string[]
  readonly prebuiltSystem?: string[]
  readonly prefixMessageCount?: number
  readonly messages: ModelMessage[]
  readonly small?: boolean
  readonly tools: Record<string, Tool>
  readonly toolSchema?: readonly string[]
  readonly provider: Provider.Info
  readonly auth: Auth.Info | undefined
  readonly plugin: Plugin.Interface
  readonly flags: RuntimeFlags.Info
  readonly isWorkflow: boolean
  readonly toolChoice?: "auto" | "required" | "none"
}

export type Prepared = {
  readonly system: string[]
  readonly messages: ModelMessage[]
  readonly tools: Record<string, Tool>
  readonly params: {
    readonly temperature?: number
    readonly topP?: number
    readonly topK?: number
    readonly maxOutputTokens?: number
    readonly options: Record<string, any>
  }
  readonly messageTransformOptions: Record<string, any>
  readonly headers: Record<string, string>
  readonly prefixHash: string
}

const mergeOptions = (target: Record<string, any>, source: Record<string, any> | undefined): Record<string, any> =>
  mergeDeep(target, source ?? {}) as Record<string, any>

export const prepare = Effect.fn("LLMRequestPrep.prepare")(function* (input: PrepareInput) {
  const isOpenaiOauth = input.provider.id === "openai" && input.auth?.type === "oauth"
  const system =
    input.prebuiltSystem !== undefined
      ? [...input.prebuiltSystem]
      : [
          [
            ...(input.agent.prompt
              ? [input.agent.prompt]
              : SystemPrompt.provider(input.model, { webfetch: "webfetch" in resolveTools(input) })),
            ...input.system,
            ...(input.user.system ? [input.user.system] : []),
          ]
            .filter((x) => x)
            .join("\n\n"),
        ]

  if (input.prebuiltSystem === undefined) {
    const header = system[0]
    yield* input.plugin.trigger(
      "experimental.chat.system.transform",
      { sessionID: input.sessionID, model: input.model },
      { system },
    )
    if (system.length > 2 && system[0] === header) {
      const rest = system.slice(1)
      system.length = 0
      system.push(header, rest.join("\n\n"))
    }
  }

  const variant =
    !input.small && input.model.variants && input.user.model.variant
      ? input.model.variants[input.user.model.variant]
      : {}
  const base = input.small
    ? ProviderTransform.smallOptions(input.model)
    : ProviderTransform.options({
        model: input.model,
        sessionID: input.sessionID,
        parentSessionID: input.parentSessionID,
        providerOptions: input.provider.options,
      })
  const options = mergeOptions(mergeOptions(mergeOptions(base, input.model.options), input.agent.options), variant)
  // DeepSeek v4 models run in thinking mode by default and reject forced
  // tool_choice ("Thinking mode does not support this tool_choice", HTTP 400).
  // Structured-output calls (toolChoice "required") must disable thinking so
  // the StructuredOutput tool is accepted; normal calls keep their settings.
  if (input.toolChoice === "required" && input.model.providerID.startsWith("deepseek")) {
    options.thinking = { type: "disabled" }
  }
  if (
    input.model.api.npm === "@ai-sdk/azure" &&
    (input.provider.options.useCompletionUrls || input.model.options.useCompletionUrls || options.useCompletionUrls)
  ) {
    delete options.reasoningSummary
    delete options.include
  }
  if (isOpenaiOauth) options.instructions = system.join("\n")

  const messages =
    isOpenaiOauth || input.isWorkflow
      ? input.messages
      : [
          ...system.map(
            (x): ModelMessage => ({
              role: "system",
              content: x,
            }),
          ),
          ...input.messages,
        ]

  const params = yield* input.plugin.trigger(
    "chat.params",
    {
      sessionID: input.sessionID,
      agent: input.agent.name,
      model: input.model,
      provider: input.provider,
      message: input.user,
    },
    {
      temperature: input.model.capabilities.temperature
        ? (input.agent.temperature ?? ProviderTransform.temperature(input.model))
        : undefined,
      topP: input.agent.topP ?? ProviderTransform.topP(input.model),
      topK: ProviderTransform.topK(input.model),
      maxOutputTokens: ProviderTransform.maxOutputTokens(input.model, input.flags.outputTokenMax),
      options,
    },
  )

  const { headers: pluginHeaders } = yield* input.plugin.trigger(
    "chat.headers",
    {
      sessionID: input.sessionID,
      agent: input.agent.name,
      model: input.model,
      provider: input.provider,
      message: input.user,
    },
    {
      headers: {},
    },
  )

  const tools = resolveTools(input)
  // Codex parity: OpenAI Responses-family providers hardcode `strict: false`
  // on every function tool so MCP-sourced and dynamic schemas that don't
  // satisfy OpenAI's structured-outputs constraints still register.
  if (
    input.model.api.npm === "@ai-sdk/openai" ||
    input.model.api.npm === "@ai-sdk/azure" ||
    input.model.api.npm === "@ai-sdk/amazon-bedrock/mantle"
  ) {
    for (const key of Object.keys(tools)) tools[key] = { ...tools[key], strict: false }
  }
  if (
    input.model.providerID.includes("github-copilot") &&
    Object.keys(tools).length === 0 &&
    hasToolCalls(input.messages)
  ) {
    // Copilot needs a tools field when replaying prior tool calls, even if no tools are currently enabled.
    tools["_noop"] = aiTool({
      description: "Do not call this tool. It exists only for API compatibility and must never be invoked.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          reason: { type: "string", description: "Unused" },
        },
      }),
      execute: async () => ({ output: "", title: "", metadata: {} }),
    })
  }

  const opencodeProjectID = input.model.providerID.startsWith("opencode")
    ? (yield* InstanceState.context).project.id
    : undefined

  const routingSessionID =
    input.agent.name === "checkpoint-writer" ? (input.parentSessionID ?? input.sessionID) : input.sessionID
  // Follows MiMo 0.1.12 packages/opencode/src/session/llm.ts:758 (ProviderTransform.tools).
  // Marked after sorting so the breakpoint lands on the last tool definition as sent.
  const sortedTools = ProviderTransform.tools(
    Object.fromEntries(Object.entries(tools).toSorted(([a], [b]) => a.localeCompare(b))),
    input.model,
  )
  const sharedMessages =
    input.prefixMessageCount === undefined ? input.messages : input.messages.slice(0, input.prefixMessageCount)

  const headers: Record<string, string> = {
    "x-opencode-session-id": routingSessionID,
    "x-opencode-session": routingSessionID,
    ...(input.parentSessionID ? { "x-opencode-parent-session-id": input.parentSessionID } : {}),
    ...(input.model.providerID.startsWith("opencode")
      ? {
          ...(opencodeProjectID ? { "x-opencode-project": opencodeProjectID } : {}),
          "x-opencode-request": input.user.id,
          "x-opencode-client": input.flags.client,
          "x-hordecode-client": input.flags.client,
          "User-Agent": USER_AGENT,
        }
      : {
          "x-session-affinity": routingSessionID,
          "X-Session-Id": routingSessionID,
          "User-Agent": USER_AGENT,
        }),
    ...(input.parentSessionID ? { "x-parent-session-id": input.parentSessionID } : {}),
    ...input.model.headers,
    ...pluginHeaders,
  }

  return {
    system,
    messages,
    tools: sortedTools,
    params,
    messageTransformOptions: options,
    prefixHash: requestPrefixHash(system, sortedTools, sharedMessages),
    headers: headers,
  }
})

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== "object") return typeof value === "function" ? undefined : value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined && typeof entry !== "function")
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  )
}

function requestPrefixHash(system: string[], tools: Record<string, Tool>, messages: ModelMessage[]): string {
  const serialized = JSON.stringify(canonicalize({ system, tools, messages }))
  return createHash("sha256").update(serialized).digest("hex").slice(0, 12)
}

function resolveTools(
  input: Pick<PrepareInput, "tools" | "toolSchema" | "agent" | "permission" | "user">,
) {
  const disabled = Permission.disabled(
    Object.keys(input.tools),
    Agent.runtimePermission(input.agent, input.permission),
  )
  const advertised = input.toolSchema ? new Set(input.toolSchema) : undefined
  return Record.filter(
    input.tools,
    (_, k) => input.user.tools?.[k] !== false && !disabled.has(k) && (!advertised || advertised.has(k)),
  )
}

export function hasToolCalls(messages: ModelMessage[]): boolean {
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (part.type === "tool-call" || part.type === "tool-result") return true
    }
  }
  return false
}

export * as LLMRequestPrep from "./request"
