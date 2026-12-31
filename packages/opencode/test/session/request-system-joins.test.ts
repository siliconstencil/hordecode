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

const flags = { client: "test", outputTokenMax: false } as unknown as RuntimeFlags.Info

function agent() {
  return {
    name: "build",
    mode: "primary",
    prompt: "Base prompt",
    options: {},
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  } as unknown as Agent.Info
}

function user(sessionID: string, id: string) {
  return {
    id: MessageID.make(id),
    sessionID: SessionID.make(sessionID),
    role: "user",
    time: { created: 0 },
    agent: "build",
    model: { providerID, modelID },
  } satisfies SessionV1.User
}

function prepare(input: { system: string[]; plugin: Plugin.Interface; userSystem?: string }) {
  return Effect.runPromise(
    LLMRequestPrep.prepare({
      user: { ...user("ses_request_joins", "msg_request_joins"), system: input.userSystem } as any,
      sessionID: "ses_request_joins",
      model,
      agent: agent(),
      system: input.system,
      messages: [{ role: "user", content: "Hello" }],
      tools: {},
      provider: ProviderTest.info({}, model),
      auth: undefined,
      plugin: input.plugin,
      flags,
      isWorkflow: false,
    } as any),
  )
}

const identityPlugin = {
  trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
  list: () => Effect.succeed([]),
  init: () => Effect.void,
  reloadFileHooks: () => Effect.void,
} as unknown as Plugin.Interface

describe("request system section joins", () => {
  it("joins prompt, system sections and user system with a blank line", async () => {
    const prepared = await prepare({
      system: ["Section A", "Section B"],
      plugin: identityPlugin,
      userSystem: "User system",
    })

    expect(prepared.system).toEqual(["Base prompt\n\nSection A\n\nSection B\n\nUser system"])
  })

  it("joins plugin-appended system sections with a blank line", async () => {
    const plugin = {
      trigger: (name: string, _input: unknown, output: unknown) =>
        name === "experimental.chat.system.transform"
          ? Effect.sync(() => {
              const value = output as { system: string[] }
              value.system.push("Plugin A", "Plugin B")
              return value
            })
          : Effect.succeed(output),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
      reloadFileHooks: () => Effect.void,
    } as unknown as Plugin.Interface

    const prepared = await prepare({ system: ["Section A"], plugin })

    expect(prepared.system).toEqual(["Base prompt\n\nSection A", "Plugin A\n\nPlugin B"])
  })
})
