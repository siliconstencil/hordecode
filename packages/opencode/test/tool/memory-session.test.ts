// memory_session without a thread_id defaults to the root session of the
// caller's parent chain, so a subagent's episode belongs to its conversation.
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Memory } from "@opencode-ai/memory"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { MemorySessionTool } from "../../src/tool/memory-session"
import { Session } from "@/session/session"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "@/tool/truncate"
import { SessionID, MessageID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

type Saved = { thread_id?: string; summary: string }

const parents: Record<string, string | undefined> = {
  ses_child: "ses_mid",
  ses_mid: "ses_root",
  ses_root: undefined,
}

function harness(saved: Saved[]) {
  const memoryLayer = Layer.mock(Memory.Service, {
    saveSession: (input: Saved) =>
      Effect.sync(() => {
        saved.push(input)
        return { id: 1 }
      }),
  })
  const sessionLayer = Layer.mock(Session.Service, {
    get: (id: string) => Effect.succeed({ id, parentID: parents[id] } as never),
  })
  return testEffect(Layer.mergeAll(memoryLayer, sessionLayer, AppNodeBuilder.build(LayerNode.group([Truncate.node, Agent.node]))))
}

const ctxFor = (sessionID: string, agent: string) => ({
  sessionID: SessionID.make(sessionID),
  messageID: MessageID.make("msg_memory_session"),
  callID: "",
  agent,
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

describe("memory_session default thread_id", () => {
  const saved: Saved[] = []
  const itTool = harness(saved)

  itTool.instance("a subagent without thread_id writes the root session id", () =>
    Effect.gen(function* () {
      const tool = yield* MemorySessionTool
      const instance = yield* tool.init()
      yield* instance.execute({ summary: "subagent episode" }, ctxFor("ses_child", "build"))
      expect(saved.at(-1)?.thread_id).toBe("ses_root")
    }),
  )

  itTool.instance("a root session writes its own id", () =>
    Effect.gen(function* () {
      const tool = yield* MemorySessionTool
      const instance = yield* tool.init()
      yield* instance.execute({ summary: "root episode" }, ctxFor("ses_root", "build"))
      expect(saved.at(-1)?.thread_id).toBe("ses_root")
    }),
  )

  itTool.instance("an explicit thread_id is unchanged", () =>
    Effect.gen(function* () {
      const tool = yield* MemorySessionTool
      const instance = yield* tool.init()
      yield* instance.execute({ thread_id: "free-text-thread", summary: "explicit" }, ctxFor("ses_child", "build"))
      expect(saved.at(-1)?.thread_id).toBe("free-text-thread")
    }),
  )
})
