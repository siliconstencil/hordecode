import { Effect } from "effect"
import { tool, jsonSchema, type Tool as AITool } from "ai"
import { SessionV1, type WithParts } from "@opencode-ai/core/v1/session"
import { ModelV2 } from "@opencode-ai/core/model"
import { LLM } from "./llm"
import { MessageV2 } from "./message-v2"
import { ToolRegistry } from "@/tool/registry"
import { ProviderTransform } from "@/provider/transform"
import { ToolJsonSchema } from "@/tool/json-schema"
import type { SessionID } from "./schema"
import type { Agent } from "../agent/agent"
import { runtimePermission } from "../agent/agent"
import { Permission } from "@/permission"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import type { Provider } from "@/provider/provider"

export const buildLLMRequestPrefix = Effect.fn("Session.buildLLMRequestPrefix")(function* (input: {
  sessionID: SessionID
  agent: Agent.Info
  model: Provider.Model
  msgs: WithParts[]
  additions: string[]
  permission?: PermissionV1.Ruleset
}) {
  const llm = yield* LLM.Service
  const registry = yield* ToolRegistry.Service
  const inheritedMessages = yield* MessageV2.toModelMessagesEffect(input.msgs, input.model)
  const lastUserMsg = input.msgs.findLast((m) => m.info.role === "user")
  const lastUser = lastUserMsg?.info as SessionV1.User | undefined
  const toolDefs = yield* registry.tools({
    modelID: ModelV2.ID.make(input.model.api.id),
    providerID: input.model.providerID,
    agent: input.agent,
  })
  const ids = toolDefs.map((item) => item.id)
  const system = yield* llm.buildSystemArray({
    agent: input.agent,
    model: input.model,
    system: input.additions,
    user: lastUser,
    sessionID: input.sessionID as string,
    agentID: lastUser?.agentID,
    webfetch:
      ids.includes("webfetch") &&
      lastUser?.tools?.webfetch !== false &&
      !Permission.disabled(ids, runtimePermission(input.agent, input.permission)).has("webfetch"),
  })
  const tools: Record<string, AITool> = {}
  for (const item of toolDefs) {
    const schema = ProviderTransform.schema(input.model, ToolJsonSchema.fromTool(item))
    tools[item.id] = tool({
      description: item.description,
      inputSchema: jsonSchema(schema),
    })
  }
  return { system, tools, inheritedMessages }
})
