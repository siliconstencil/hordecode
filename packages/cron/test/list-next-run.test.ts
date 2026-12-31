import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Scheduler, layer as schedLayer, type FireOutcome } from "../src/scheduler"
import { clearSessionCronTasks } from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { getLoopStateFilePath } from "../src/loop-state"
import { rm } from "fs/promises"

describe("scheduler list carries nextRunAt", () => {
  beforeEach(async () => {
    LoopState.clearAllLoopStates()
    clearSessionCronTasks()
    await rm(getLoopStateFilePath(), { force: true }).catch(() => {})
  })
  afterEach(async () => {
    await Effect.runPromise(Effect.provide(Effect.flatMap(Scheduler, (s) => s.stop()), schedLayer))
  })

  it("gives the next run right after add, before any tick", async () => {
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: process.cwd(),
        sessionID: "next-run",
        isLoading: () => false,
        isKilled: () => false,
        onFire: (): FireOutcome => ({ ok: true }),
        onLoopEnded: () => {},
        dir: process.cwd(),
      })
      const task = yield* sched.add({
        session_id: "next-run",
        cron: "*/5 * * * *",
        prompt: "p",
        name: "five",
        recurring: true,
        durable: false,
      })
      const listed = (yield* sched.list({ session_id: "next-run" })).find((t) => t.id === task.id)
      expect(listed?.nextRunAt).toBeGreaterThan(task.createdAt)
      expect(listed!.nextRunAt! - task.createdAt).toBeLessThanOrEqual(6 * 60_000)
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  })
})
