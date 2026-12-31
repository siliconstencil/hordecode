import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { SessionID, MessageID } from "../../src/session/schema"
import { ORPHAN_AGE_MS, sweepOrphanAssistants, sweepOrphanToolParts } from "../../src/session/orphan-sweep"

const sessionID = SessionID.make("ses_orphan")

const assistant = (created: number, completed?: number, agentID?: string) =>
  ({
    info: {
      id: MessageID.make("msg_a"),
      sessionID,
      role: "assistant",
      agentID,
      time: completed === undefined ? { created } : { created, completed },
      parentID: MessageID.make("msg_p"),
      modelID: "test",
      providerID: "test",
      mode: "build",
      agent: "build",
      path: { cwd: "/", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [],
  }) as unknown as SessionV1.WithParts

const user = () =>
  ({
    info: {
      id: MessageID.make("msg_u"),
      sessionID,
      role: "user",
      time: { created: 1 },
      agent: "build",
      model: { providerID: "test", modelID: "test" },
    },
    parts: [],
  }) as unknown as SessionV1.WithParts

const run = (msgs: SessionV1.WithParts[], immediate: boolean, running: Record<string, boolean> = {}) => {
  const updated: SessionV1.Info[] = []
  return Effect.runPromise(
    sweepOrphanAssistants(
      {
        messages: () => Effect.succeed(msgs),
        isRunning: (agentID) => Effect.succeed(running[agentID] ?? false),
        updateMessage: (msg) => {
          updated.push(msg)
          return Effect.void
        },
      },
      sessionID,
      immediate,
    ).pipe(Effect.map(() => updated)),
  )
}

describe("sweepOrphanAssistants", () => {
  test("settles an assistant row older than the age gate", async () => {
    const now = Date.now()
    const row = assistant(now - ORPHAN_AGE_MS - 1000)
    const updated = await run([row], false)
    expect(updated.length).toBe(1)
    expect(row.info.role === "assistant" && row.info.time.completed).toBeGreaterThan(0)
    expect(row.info.role === "assistant" && row.info.error?.name).toBe("MessageAbortedError")
  })

  test("leaves a fresh orphan alone when the session is busy", async () => {
    const row = assistant(Date.now() - 1000)
    const updated = await run([row], false)
    expect(updated.length).toBe(0)
    expect(row.info.role === "assistant" && row.info.time.completed).toBeUndefined()
  })

  test("settles a fresh orphan when the session is idle", async () => {
    const row = assistant(Date.now() - 1000)
    const updated = await run([row], true)
    expect(updated.length).toBe(1)
  })

  test("skips rows that already completed", async () => {
    const row = assistant(Date.now() - ORPHAN_AGE_MS - 1000, 1)
    const updated = await run([row], true)
    expect(updated.length).toBe(0)
  })

  test("skips non-assistant rows", async () => {
    const updated = await run([user()], true)
    expect(updated.length).toBe(0)
  })

  test("never settles a fresh row whose slice has a live runner", async () => {
    const row = assistant(Date.now() - 1000, undefined, "worker")
    const updated = await run([row], true, { worker: true })
    expect(updated.length).toBe(0)
    expect(row.info.role === "assistant" && row.info.time.completed).toBeUndefined()
  })
})

const toolPart = (status: "pending" | "running") =>
  ({
    id: "prt_tool",
    sessionID,
    messageID: MessageID.make("msg_a"),
    type: "tool",
    callID: "call_1",
    tool: "bash",
    state:
      status === "running"
        ? { status: "running", input: {}, time: { start: 5 } }
        : { status: "pending", input: {}, raw: "" },
  }) as unknown as SessionV1.ToolPart

const assistantWithTool = (part: SessionV1.ToolPart) =>
  ({ ...assistant(Date.now() - 1000), parts: [part] }) as SessionV1.WithParts

const runParts = (msgs: SessionV1.WithParts[], idle: boolean, running: Record<string, boolean> = {}) => {
  const updated: SessionV1.Part[] = []
  return Effect.runPromise(
    sweepOrphanToolParts(
      {
        messages: () => Effect.succeed(msgs),
        isRunning: (agentID) => Effect.succeed(running[agentID] ?? false),
        updatePart: (part) => {
          updated.push(part)
          return Effect.succeed(part)
        },
      },
      sessionID,
      idle,
    ).pipe(Effect.map(() => updated)),
  )
}

describe("sweepOrphanToolParts", () => {
  test("settles a stale running tool part in the main slice when idle", async () => {
    const row = assistantWithTool(toolPart("running"))
    const updated = await runParts([row], true)
    expect(updated.length).toBe(1)
    const part = updated[0]
    expect(part.type === "tool" && part.state.status).toBe("error")
    expect(part.type === "tool" && part.state.status === "error" && part.state.error).toBe(
      "Tool execution aborted",
    )
    expect(
      part.type === "tool" && part.state.status === "error" && part.state.metadata?.interrupted,
    ).toBe(true)
  })

  test("settles a pending tool part when idle", async () => {
    const row = assistantWithTool(toolPart("pending"))
    const updated = await runParts([row], true)
    expect(updated.length).toBe(1)
    expect(updated[0].type === "tool" && updated[0].state.status).toBe("error")
  })

  test("leaves tool parts untouched while the main runner is live", async () => {
    const row = assistantWithTool(toolPart("running"))
    const updated = await runParts([row], true, { main: true })
    expect(updated.length).toBe(0)
  })

  test("leaves tool parts untouched when the session is busy", async () => {
    const row = assistantWithTool(toolPart("running"))
    const updated = await runParts([row], false)
    expect(updated.length).toBe(0)
  })
})
