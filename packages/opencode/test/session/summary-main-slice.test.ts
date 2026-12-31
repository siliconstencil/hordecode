import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"

import { SessionSummary } from "../../src/session/summary"
import { Session } from "../../src/session/session"
import { Snapshot } from "../../src/snapshot"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Config } from "../../src/config/config"
import { MessageID, SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const sessionID = SessionID.make("ses_summary_main")
const messageID = MessageID.make("msg_summary_main")
const supervisorMessageID = MessageID.make("msg_summary_supervisor")

let calls: { sessionID: string; agentID?: string }[] = []
let allMessages: SessionV1.WithParts[] = []

const sessionLayer = Layer.mock(Session.Service, {
  messages: (input) => {
    calls.push(input)
    return Effect.succeed(input.agentID === "*" ? allMessages : allMessages.slice(0, 1))
  },
  updateMessage: <T extends SessionV1.Info>(msg: T) => Effect.succeed(msg),
  setSummary: () => Effect.void,
})

const configLayer = Layer.mock(Config.Service, {
  get: () => Effect.succeed({ snapshot: true } as ConfigV1.Info),
})

const it = testEffect(
  AppNodeBuilder.build(SessionSummary.node, [
    [Session.node, sessionLayer],
    [Config.node, configLayer],
    [Snapshot.node, Layer.mock(Snapshot.Service, {})],
    [EventV2Bridge.node, Layer.mock(EventV2Bridge.Service, {})],
  ]),
)

describe("SessionSummary.summarize", () => {
  it.live("reads only the main slice", () => {
    calls = []
    allMessages = []
    return Effect.gen(function* () {
      const svc = yield* SessionSummary.Service
      yield* svc.summarize({ sessionID, messageID })
      expect(calls).toHaveLength(1)
      expect(calls[0].agentID).toBe("main")
    })
  })
})

describe("SessionSummary.diff", () => {
  it.live("reads every agent slice", () => {
    calls = []
    allMessages = [
      {
        info: {
          id: messageID,
          sessionID,
          role: "user",
          time: { created: 1 },
          agent: "build",
          model: { providerID: "test", modelID: "test" },
          summary: { diffs: [{ file: "main.ts", patch: "@@ main", additions: 1, deletions: 0 }] },
        },
        parts: [],
      },
      {
        info: {
          id: supervisorMessageID,
          sessionID,
          role: "user",
          time: { created: 2 },
          agent: "build",
          agentID: "general-1",
          model: { providerID: "test", modelID: "test" },
          summary: { diffs: [{ file: "supervisor.ts", patch: "@@ supervisor", additions: 2, deletions: 1 }] },
        },
        parts: [],
      },
    ] as unknown as SessionV1.WithParts[]
    return Effect.gen(function* () {
      const svc = yield* SessionSummary.Service
      const all = yield* svc.diff({ sessionID })
      expect(calls).toHaveLength(1)
      expect(calls[0].agentID).toBe("*")
      expect(all.map((item) => item.file)).toEqual(["main.ts", "supervisor.ts"])

      const selected = yield* svc.diff({ sessionID, messageID: supervisorMessageID })
      expect(selected.map((item) => item.file)).toEqual(["supervisor.ts"])
    })
  })
})
