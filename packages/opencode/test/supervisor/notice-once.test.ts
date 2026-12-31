// B3: a parent hears about one result of its subagent once. A message to a running subagent joins that run, and the wake
// it causes reported the same answer a second time; a result read with `supervisor wait` came again as a notice.
// MiMo 0.1.12 inbox/inbox.ts wakes without a report and leaves the waited result queued.

import { describe, expect } from "bun:test"
import { Deferred, Effect } from "effect"
import { Database, eq } from "@opencode-ai/core/storage"
import { InboxTable } from "@opencode-ai/inbox/inbox.sql"
import { Inbox } from "@opencode-ai/inbox"
import { Supervisor } from "@opencode-ai/supervisor/spawn"
import { Session } from "@/session/session"
import { reply } from "../lib/llm-server"
import { SessionPrompt } from "../../src/session/prompt"
import { allowAll, it, useServerConfig } from "./r6-harness"
import { pollWithTimeout } from "../lib/effect"

const rowsOf = (sessionID: string) =>
  Database.use((db) =>
    db
      .select()
      .from(InboxTable)
      .where(eq(InboxTable.receiver_session_id, sessionID as never))
      .all(),
  )

const notices = (sessionID: string) =>
  rowsOf(sessionID)
    .filter((row) => row.type === "supervisor_notification")
    .map((row) => (row.content as { text: string }).text)

const setup = (background: boolean) =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const sessions = yield* Session.Service
    const supervisor = yield* Supervisor.Service
    const inbox = yield* Inbox.Service
    const parent = yield* sessions.create({ title: "notice once", permission: allowAll })
    const gate = Promise.withResolvers<void>()
    yield* llm.push(reply().wait(gate.promise).text("first answer").stop())
    const spawned = yield* supervisor.spawn({
      mode: "subagent",
      sessionID: parent.id,
      agentType: "general",
      description: "notice once child",
      task: "Answer.",
      context: "none",
      tools: "INHERIT",
      background,
      lifecycle: "ephemeral",
    })
    yield* llm.wait(1)
    const send = (content: string) =>
      inbox.send({
        receiverSessionID: spawned.sessionID,
        receiverSupervisorID: spawned.supervisorID,
        senderSessionID: parent.id,
        senderSupervisorID: "main",
        content,
      })
    return { llm, parent, spawned, send, release: gate.resolve }
  })

describe("one notice per subagent result", () => {
  it.instance(
    "a message to a running subagent adds no second notice",
    () =>
      Effect.gen(function* () {
        const run = yield* setup(true)
        yield* run.llm.text("second answer")
        yield* run.send("also look at b")
        yield* run.send("and at c")
        yield* Effect.sleep(200)
        run.release()
        yield* Deferred.await(run.spawned.outcome).pipe(Effect.timeout(15_000))
        yield* Effect.sleep(1_000)
        expect(notices(run.parent.id)).toHaveLength(1)
      }),
    30_000,
  )

  it.instance(
    "a message to a foreground subagent adds no notice: the caller gets the result",
    () =>
      Effect.gen(function* () {
        const run = yield* setup(false)
        yield* run.llm.text("second answer")
        yield* run.send("also look at b")
        yield* Effect.sleep(200)
        run.release()
        yield* Deferred.await(run.spawned.outcome).pipe(Effect.timeout(15_000))
        yield* Effect.sleep(1_000)
        expect(notices(run.parent.id)).toHaveLength(0)
      }),
    30_000,
  )

  it.instance(
    "a message after the run is answered in a notice of its own",
    () =>
      Effect.gen(function* () {
        const run = yield* setup(true)
        run.release()
        yield* Deferred.await(run.spawned.outcome).pipe(Effect.timeout(15_000))
        yield* run.llm.text("late answer")
        yield* run.send("one more thing")
        const texts = yield* pollWithTimeout(
          Effect.sync(() => (notices(run.parent.id).length >= 2 ? notices(run.parent.id) : undefined)),
          "the late answer was not reported",
          "10 seconds",
        )
        expect(texts).toHaveLength(2)
        expect(texts[1]).toContain("late answer")
      }),
    30_000,
  )

  // The parent's turn starts while the child still runs; `wait` is the call it makes, or it makes none.
  const parentRun = (wait: boolean) =>
    Effect.gen(function* () {
      const run = yield* setup(true)
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      if (wait) {
        yield* run.llm.tool("supervisor", {
          operation: { action: "wait", supervisor_id: run.spawned.supervisorID, timeout_ms: 15_000 },
        })
      }
      yield* run.llm.text("parent done")
      yield* run.llm.text("parent read the notice")
      if (wait) yield* Effect.sync(() => setTimeout(run.release, 500))
      yield* prompt.prompt({ sessionID: run.parent.id, agent: "build", parts: [{ type: "text", text: "go" }] })
      run.release()
      yield* pollWithTimeout(
        Effect.sync(() => (rowsOf(run.parent.id).some((row) => row.state === "delivered") ? true : undefined)),
        "the notice was not settled",
        "15 seconds",
      )
      yield* Effect.sleep(500)
      const messages = yield* sessions.messages({ sessionID: run.parent.id })
      const waited = messages.flatMap((message) =>
        message.parts.flatMap((part) => (part.type === "tool" && part.state.status === "completed" ? [part.state.output] : [])),
      )
      if (wait) expect(waited.join()).toContain("first answer")
      return messages
        .flatMap((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))
        .filter((text) => text.includes("<supervisor-notification>"))
    })

  it.instance(
    "a result read with wait is not delivered again",
    () =>
      Effect.gen(function* () {
        expect(yield* parentRun(true)).toEqual([])
      }),
    40_000,
  )

  it.instance(
    "a result nobody waited for arrives as a notice",
    () =>
      Effect.gen(function* () {
        const texts = yield* parentRun(false)
        expect(texts).toHaveLength(1)
        expect(texts[0]).toContain("first answer")
      }),
    40_000,
  )
})
