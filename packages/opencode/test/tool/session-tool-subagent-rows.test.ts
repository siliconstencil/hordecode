// The session tool reads a subagent child's supervisor row with listBySession, because a
// subagent row is keyed (child session, "<agent>-N") and not (child session, child session).
// status must return that row; the dashboard must not list a subagent child as a peer.
// The registry mock keeps the real primary-key semantics (session_id, supervisor_id).
import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import type { Supervisor } from "@opencode-ai/supervisor"
import { Inbox } from "@opencode-ai/inbox"
import { Session } from "../../src/session/session"
import { Provider } from "../../src/provider/provider"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "../../src/tool/truncate"
import { SessionTool } from "../../src/tool/session"
import { MessageID, SessionID } from "../../src/session/schema"
import { Bus } from "@opencode-ai/bus"
import { Worktree } from "../../src/worktree"
import { Config } from "../../src/config/config"
import type { Context } from "../../src/tool/tool"
import { testEffect } from "../lib/effect"

const CHILD = SessionID.make("ses-child")
const PEER = SessionID.make("ses-peer")
const WRITER = SessionID.make("ses-writer")

// One subagent row, keyed the way spawnSubagent registers it: (child session, "general-1").
const rows: Supervisor[] = [
  {
    sessionID: CHILD,
    supervisorID: "general-1",
    mode: "subagent",
    status: "idle",
    lastOutcome: "success",
    lifecycle: "ephemeral",
    agent: "general",
    description: "subagent child",
    contextMode: "none",
    background: false,
    lastTurnTime: 0,
    turnCount: 1,
    time: { created: 0, updated: 0 },
  } as unknown as Supervisor,
  {
    sessionID: PEER,
    supervisorID: PEER,
    mode: "peer",
    status: "running",
    lifecycle: "ephemeral",
    agent: "general",
    description: "peer child",
    contextMode: "none",
    background: true,
    lastTurnTime: 0,
    turnCount: 0,
    time: { created: 0, updated: 0 },
  } as unknown as Supervisor,
  {
    sessionID: WRITER,
    supervisorID: "checkpoint-writer-1",
    mode: "subagent",
    status: "running",
    lifecycle: "ephemeral",
    agent: "checkpoint-writer",
    description: "checkpoint writer",
    contextMode: "none",
    background: true,
    lastTurnTime: 0,
    turnCount: 0,
    time: { created: 0, updated: 0 },
  } as unknown as Supervisor,
]

let updateAgentCalls: { sessionID: SessionID; supervisorID: string; agent: string }[] = []
let messageCalls: { sessionID: SessionID; agentID?: string }[] = []
let updatedMessages: { id: string; sessionID: string; role: string; agent?: string }[] = []

const layer = Layer.mergeAll(
  Layer.mock(Bus.Service, {
    publish: () => Effect.void,
    subscribe: () => {
      throw new Error("subscribe not used in test")
    },
    subscribeAll: () => {
      throw new Error("subscribeAll not used in test")
    },
    subscribeCallback: () => Effect.succeed(() => {}),
    subscribeAllCallback: () => Effect.succeed(() => {}),
  }),
  Layer.mock(SupervisorRegistryService.Service, {
    get: (sessionID: SessionID, supervisorID: string) =>
      Effect.succeed(rows.find((row) => row.sessionID === sessionID && row.supervisorID === supervisorID)),
    listBySession: (sessionID: SessionID) => Effect.succeed(rows.filter((row) => row.sessionID === sessionID)),
    updateAgent: (sessionID: SessionID, supervisorID: string, agent: string) => {
      updateAgentCalls.push({ sessionID, supervisorID, agent })
      return Effect.void
    },
  } as never),
  Layer.mock(Inbox.Service, {}),
  Layer.mock(Session.Service, {
    messages: (input: { sessionID: SessionID; agentID?: string }) => {
      messageCalls.push(input)
      if (input.sessionID === CHILD && input.agentID === "general-1") {
        return Effect.succeed([
          {
            info: {
              id: MessageID.make("msg-child-user"),
              sessionID: CHILD,
              role: "user",
              agent: "general",
              agentID: "general-1",
              time: { created: 1 },
              model: { providerID: "test", modelID: "test" },
            },
            parts: [],
          },
          {
            info: {
              id: MessageID.make("msg-child-assistant"),
              sessionID: CHILD,
              role: "assistant",
              agent: "general",
              agentID: "general-1",
              time: { created: 2 },
            },
            parts: [],
          },
        ] as never)
      }
      return Effect.succeed([])
    },
    updateMessage: (msg: { id: string; sessionID: string; role: string; agent?: string }) => {
      updatedMessages.push(msg)
      return Effect.succeed(msg as never)
    },
    children: () =>
      Effect.succeed([
        { id: CHILD, title: "subagent child", directory: process.cwd() },
        { id: PEER, title: "peer child", directory: process.cwd() },
        { id: WRITER, title: "checkpoint-writer: range", directory: process.cwd() },
      ] as unknown as Session.Info[]),
    // The subagent child must be admitted like any other row, so it
    // lives in the instance directory the tool runs in.
    get: () => Effect.succeed({ id: CHILD, directory: process.cwd(), parentID: "ses-parent" } as unknown as Session.Info),
  } as unknown as Session.Interface),
  Layer.mock(Provider.Service, {}),
  Layer.mock(Agent.Service, {
    get: () => Effect.succeed({ name: "main" } as unknown as Agent.Info),
  }),
  Layer.mock(Truncate.Service, {
    output: (text: string) => Effect.succeed({ content: text, truncated: false } as const),
  }),
  // The create path reads the subagent limits from config; defaults apply when unset.
  Layer.mock(Config.Service, {
    get: () => Effect.succeed({} as never),
  }),
  Layer.mock(Worktree.Service, {
    list: () => Effect.succeed([]),
  } as unknown as Worktree.Interface),
)

const it = testEffect(layer)

const ctx: Context = {
  sessionID: SessionID.make("ses-parent"),
  messageID: MessageID.ascending(),
  agent: "main",
  abort: new AbortController().signal,
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

describe("session tool subagent rows", () => {
  it.live("status reports a subagent child's registry row instead of unknown", () =>
    Effect.gen(function* () {
      const info = yield* SessionTool
      const def = yield* info.init()
      const result = yield* def.execute({ operation: { action: "status", sessionID: CHILD } } as never, ctx)
      const parsed = JSON.parse(result.output) as { status: string; lastOutcome?: string }
      expect(parsed.status).not.toBe("unknown")
      expect(parsed.status).toBe("idle")
      expect(parsed.lastOutcome).toBe("success")
    }),
  )

  it.live("dashboard fleet lists peer children and omits the checkpoint writer host", () =>
    Effect.gen(function* () {
      const info = yield* SessionTool
      const def = yield* info.init()
      const result = yield* def.execute({ operation: { action: "dashboard" } } as never, ctx)
      expect(result.title).toBe("Fleet: 1")
      expect(result.output).toContain(PEER)
      expect(result.output).not.toContain(WRITER)
      expect(result.output).not.toContain("checkpoint-writer")
    }),
  )

  it.live("setmode rewrites the subagent child's own slice", () =>
    Effect.gen(function* () {
      updateAgentCalls = []
      messageCalls = []
      updatedMessages = []
      const info = yield* SessionTool
      const def = yield* info.init()
      const result = yield* def.execute({ operation: { action: "setmode", sessionID: CHILD, mode: "plan" } } as never, ctx)

      expect(result.output).not.toContain("no turns yet")
      expect(messageCalls).toContainEqual({ sessionID: CHILD, agentID: "general-1" })
      expect(updateAgentCalls).toContainEqual({ sessionID: CHILD, supervisorID: "general-1", agent: "plan" })
      expect(updatedMessages).toHaveLength(2)
      expect(updatedMessages.map((message) => message.role)).toEqual(["user", "assistant"])
      expect(updatedMessages.every((message) => message.agent === "plan")).toBe(true)
    }),
  )

  it.live("send to a supervisor child refuses and points to supervisor send", () =>
    Effect.gen(function* () {
      const info = yield* SessionTool
      const def = yield* info.init()
      const exit = yield* def
        .execute({ operation: { action: "send", sessionID: CHILD, task: "ping" } } as never, ctx)
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (!Exit.isFailure(exit)) return
      const text = Cause.pretty(exit.cause)
      expect(text).toContain("targets peers")
      expect(text).toContain("supervisor send")
    }),
  )
})
