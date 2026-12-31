import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import type { Agent } from "../../src/agent/agent"
import { LLMRequestPrep } from "../../src/session/llm/request"
import type { Plugin } from "../../src/plugin"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderTest } from "../fake/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, SessionID } from "../../src/session/schema"

const providerID = ProviderV2.ID.make("commandcode")
const modelID = ModelV2.ID.make("deepseek-v4.1-flash")
const model = ProviderTest.model({
  id: modelID,
  providerID,
  api: { id: "deepseek-v4.1-flash", url: "https://example.com/v1", npm: "@ai-sdk/openai-compatible" },
})

const plugin = {
  trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
  list: () => Effect.succeed([]),
  init: () => Effect.void,
  reloadFileHooks: () => Effect.void,
} as unknown as Plugin.Interface

const flags = { client: "test", outputTokenMax: false } as unknown as RuntimeFlags.Info

function agent(name: string, mode: Agent.Info["mode"] = "primary") {
  return {
    name,
    mode,
    options: {},
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  } as unknown as Agent.Info
}

function user(sessionID: string, id: string, agentName: string) {
  return {
    id: MessageID.make(id),
    sessionID: SessionID.make(sessionID),
    role: "user",
    time: { created: 0 },
    agent: agentName,
    model: { providerID, modelID },
  } satisfies SessionV1.User
}

function prepare(input: {
  sessionID: string
  parentSessionID?: string
  agent: Agent.Info
  user: SessionV1.User
  system: string[]
  messages: any[]
  tools?: Record<string, any>
  prefixMessageCount?: number
}) {
  return Effect.runPromise(
    LLMRequestPrep.prepare({
      user: input.user,
      sessionID: input.sessionID,
      parentSessionID: input.parentSessionID,
      model,
      agent: input.agent,
      system: input.system,
      messages: input.messages,
      tools: input.tools ?? {},
      provider: ProviderTest.info({}, model),
      auth: undefined,
      plugin,
      flags,
      isWorkflow: false,
      prefixMessageCount: input.prefixMessageCount,
    } as any),
  )
}

describe("checkpoint writer request identity", () => {
  it("writer routing headers equal the parent request headers", async () => {
    const parentID = "ses_parent_checkpoint_writer"
    const childID = "ses_writer_checkpoint_writer"
    const system = ["You are the parent."]
    const parentMessages = [{ role: "user" as const, content: "parent task" }]

    const parent = await prepare({
      sessionID: parentID,
      agent: agent("build"),
      user: user(parentID, "msg_parent", "build"),
      system,
      messages: parentMessages,
    })
    const writer = await prepare({
      sessionID: childID,
      parentSessionID: parentID,
      agent: agent("checkpoint-writer", "subagent"),
      user: user(childID, "msg_writer", "checkpoint-writer"),
      system,
      messages: [...parentMessages, { role: "user" as const, content: "write the checkpoint" }],
      prefixMessageCount: parentMessages.length,
    })

    for (const header of ["x-opencode-session", "x-opencode-session-id", "x-session-affinity", "X-Session-Id"]) {
      expect(writer.headers[header]).toBe(parent.headers[header])
      expect(writer.headers[header]).toBe(parentID)
    }
    expect(writer.headers["x-opencode-session"]).toBe(parentID)
    expect(writer.headers["x-opencode-parent-session-id"]).toBe(parentID)
  })

  it("prefix hash equals the parent request prefix hash", async () => {
    const parentID = "ses_parent_hash"
    const childID = "ses_writer_hash"
    const system = ["Frozen parent system."]
    const tools = { read: { description: "Read a file", inputSchema: { type: "object" } } }
    const parentMessages = [
      { role: "user" as const, content: "parent task" },
      { role: "assistant" as const, content: "parent answer" },
    ]

    const parent = await prepare({
      sessionID: parentID,
      agent: agent("build"),
      user: user(parentID, "msg_parent_hash", "build"),
      system,
      messages: parentMessages,
      tools,
    })
    const writer = await prepare({
      sessionID: childID,
      parentSessionID: parentID,
      agent: agent("checkpoint-writer", "subagent"),
      user: user(childID, "msg_writer_hash", "checkpoint-writer"),
      system,
      messages: [...parentMessages, { role: "user" as const, content: "write the checkpoint" }],
      tools,
      prefixMessageCount: parentMessages.length,
    })

    expect(parent.prefixHash).toMatch(/^[0-9a-f]{12}$/)
    expect(writer.prefixHash).toBe(parent.prefixHash)
    expect(writer.messages.at(-1)).toMatchObject({ role: "user", content: "write the checkpoint" })

    const divergent = await prepare({
      sessionID: childID,
      parentSessionID: parentID,
      agent: agent("checkpoint-writer", "subagent"),
      user: user(childID, "msg_writer_divergent", "checkpoint-writer"),
      system: ["Changed system."],
      messages: [...parentMessages, { role: "user" as const, content: "write the checkpoint" }],
      tools,
      prefixMessageCount: parentMessages.length,
    })
    expect(divergent.prefixHash).not.toBe(parent.prefixHash)
  })

  it("normal subagent keeps its own session id in routing headers", async () => {
    const parentID = "ses_parent_subagent"
    const childID = "ses_child_subagent"

    const child = await prepare({
      sessionID: childID,
      parentSessionID: parentID,
      agent: agent("general", "subagent"),
      user: user(childID, "msg_child_subagent", "general"),
      system: ["You are a subagent."],
      messages: [{ role: "user" as const, content: "do the task" }],
    })

    for (const header of ["x-opencode-session", "x-opencode-session-id", "x-session-affinity", "X-Session-Id"]) {
      expect(child.headers[header]).toBe(childID)
    }
    expect(child.headers["x-opencode-parent-session-id"]).toBe(parentID)
    expect(child.headers["x-parent-session-id"]).toBe(parentID)
  })
})
