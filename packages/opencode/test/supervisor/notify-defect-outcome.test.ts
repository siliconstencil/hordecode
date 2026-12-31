// A background subagent's outcome must resolve even when its parent notification
// dies with a defect (a synchronous SQLITE_BUSY throw from the inbox insert). The
// outcome is resolved after notify; a defect that escaped notify left the outcome
// unresolved, so the parent's wait fell back to a row that never left pending.

import { describe, expect } from "bun:test"
import { Deferred, Effect } from "effect"
import { Inbox } from "@opencode-ai/inbox"
import { Supervisor } from "@opencode-ai/supervisor/spawn"
import { Session } from "@/session/session"
import { allowAll, it, useServerConfig } from "./supervisor-test-harness"

describe("background spawn notification defect", () => {
  it.instance("the outcome resolves when the parent notification dies", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const sessions = yield* Session.Service
      const supervisor = yield* Supervisor.Service
      const inbox = yield* Inbox.Service
      const parent = yield* sessions.create({ title: "notify defect parent", permission: allowAll })

      const original = inbox.send
      let sends = 0
      ;(inbox as { send: Inbox.Interface["send"] }).send = (() => {
        sends++
        return Effect.die(new Error("SQLITE_BUSY: database is locked"))
      }) as Inbox.Interface["send"]

      yield* llm.text("done")
      const spawned = yield* supervisor
        .spawn({
          mode: "subagent",
          sessionID: parent.id,
          agentType: "general",
          description: "notify defect child",
          task: "Reply done.",
          context: "none",
          tools: "INHERIT",
          background: true,
          lifecycle: "ephemeral",
        })
        .pipe(Effect.ensuring(Effect.void))
      const outcome = yield* Deferred.await(spawned.outcome).pipe(
        Effect.timeout(15_000),
        Effect.catchCause(() => Effect.succeed(undefined)),
        Effect.ensuring(Effect.sync(() => ((inbox as { send: Inbox.Interface["send"] }).send = original))),
      )
      expect(sends).toBeGreaterThan(0)
      expect(outcome?.status).toBe("success")
    }),
  30_000,
  )
})
