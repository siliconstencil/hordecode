import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { Question } from "@/question"
import { Provider } from "@/provider/provider"
import { Agent } from "@/agent/agent"
import { Truncate } from "@/tool/truncate"
import { PlanEnterTool, PlanExitTool } from "@/tool/plan"
import { MessageID, SessionID } from "@/session/schema"
import type { Context } from "@/tool/tool"
import { testEffect } from "../lib/effect"
import { withTmpdirInstance } from "../fixture/fixture"

const sessionID = SessionID.make("ses-plan-slice")

let messageCalls: { sessionID: SessionID; agentID?: string }[] = []
let updated: { id: string; sessionID: string; agent?: string; agentID?: string; model?: unknown }[] = []

const mainMessage = {
  info: {
    id: MessageID.make("msg-plan-main"),
    sessionID,
    role: "user",
    time: { created: 1 },
    agent: "build",
    model: { providerID: "main", modelID: "main-model" },
  },
  parts: [],
}

const supervisorMessage = {
  info: {
    id: MessageID.make("msg-plan-supervisor"),
    sessionID,
    role: "user",
    time: { created: 2 },
    agent: "build",
    agentID: "general-1",
    model: { providerID: "super", modelID: "super-model" },
  },
  parts: [],
}

const layer = Layer.mergeAll(
  Layer.mock(Session.Service, {
    messages: (input: { sessionID: SessionID; agentID?: string }) => {
      messageCalls.push(input)
      return Effect.succeed((input.agentID === "*" ? [mainMessage, supervisorMessage] : [mainMessage]) as never)
    },
    get: (id: SessionID) =>
      Effect.succeed({
        id,
        directory: "/",
        slug: "ses-plan",
        time: { created: 1, updated: 1 },
        projectID: "project",
      } as never),
    updateMessage: (msg: { id: string; sessionID: string; agent?: string; agentID?: string; model?: unknown }) => {
      updated.push(msg)
      return Effect.succeed(msg as never)
    },
    updatePart: (part: unknown) => Effect.succeed(part as never),
  } as never),
  Layer.mock(Question.Service, {
    ask: () => Effect.succeed([["Yes"]]),
  } as never),
  Layer.mock(Provider.Service, {
    defaultModel: () => Effect.succeed({ providerID: "fallback", modelID: "fallback-model" }),
  } as never),
  Layer.mock(Agent.Service, {
    get: () => Effect.succeed({ name: "test" } as never),
  } as never),
  Layer.mock(Truncate.Service, {
    output: (text: string) => Effect.succeed({ content: text, truncated: false } as never),
  } as never),
)

const it = testEffect(layer)

describe("plan tools supervisor slice", () => {
  it.live("reads every agent slice and stamps the calling slice", () =>
    withTmpdirInstance()(
      Effect.gen(function* () {
        messageCalls = []
        updated = []
        const enterInfo = yield* PlanEnterTool
        const enter = yield* enterInfo.init()
        const enterCtx: Context = {
          sessionID,
          messageID: MessageID.ascending(),
          agent: "build",
          supervisorID: "general-1",
          abort: new AbortController().signal,
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        }

        const enterResult = yield* enter.execute({}, enterCtx)
        expect(enterResult.title).toBe("Switching to plan agent")
        expect(messageCalls).toContainEqual({ sessionID, agentID: "*" })
        expect(updated).toHaveLength(1)
        expect(updated[0]?.agent).toBe("plan")
        expect(updated[0]?.agentID).toBe("general-1")
        expect(updated[0]?.model).toEqual({ providerID: "super", modelID: "super-model" })

        messageCalls = []
        updated = []
        const exitInfo = yield* PlanExitTool
        const exit = yield* exitInfo.init()
        const exitCtx: Context = {
          sessionID,
          messageID: MessageID.ascending(),
          agent: "plan",
          supervisorID: "general-1",
          abort: new AbortController().signal,
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        }

        const exitResult = yield* exit.execute({}, exitCtx)
        expect(exitResult.title).toBe("Switching to build agent")
        expect(messageCalls).toContainEqual({ sessionID, agentID: "*" })
        expect(updated).toHaveLength(1)
        expect(updated[0]?.agent).toBe("build")
        expect(updated[0]?.agentID).toBe("general-1")
        expect(updated[0]?.model).toEqual({ providerID: "super", modelID: "super-model" })
      }),
    ),
  )
})
