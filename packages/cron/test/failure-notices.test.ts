import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Scheduler, layer as schedLayer, type CronNotice, type FireOutcome } from "../src/scheduler"
import { clearSessionCronTasks, getSessionCronTasks } from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { getLoopStateFilePath } from "../src/loop-state"
import { rm } from "fs/promises"

async function withFakeNow<T>(now: number, fn: () => Promise<T>) {
  const origNow = Date.now
  // @ts-ignore
  Date.now = () => now
  try {
    return await fn()
  } finally {
    Date.now = origNow
  }
}

describe("scheduler failure notices", () => {
  beforeEach(async () => {
    LoopState.clearAllLoopStates()
    clearSessionCronTasks()
    await rm(getLoopStateFilePath(), { force: true }).catch(() => {})
  })

  afterEach(async () => {
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const sched = yield* Scheduler
          yield* sched.stop()
        }),
        schedLayer,
      ),
    )
  })

  it("emits tick_error once per failure streak and re-arms after a healthy tick", async () => {
    const notices: CronNotice[] = []
    let mode: "throw" | "ok" = "throw"
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: process.cwd(),
        sessionID: "notice-tick",
        isLoading: () => false,
        isKilled: () => false,
        onFire: (): FireOutcome => {
          if (mode === "throw") throw new Error("tick body boom")
          return { ok: true }
        },
        onLoopEnded: () => {},
        onNotice: (notice) => notices.push(notice),
        dir: process.cwd(),
      })
      const task = yield* sched.add({
        session_id: "notice-tick",
        cron: "* * * * *",
        prompt: "recurring",
        name: "recurring",
        recurring: true,
        durable: false,
      })
      const first = task.createdAt + 300_000
      yield* Effect.promise(() =>
        withFakeNow(first, () =>
          Effect.gen(function* () {
            yield* Effect.exit(sched.tickOnce())
            yield* Effect.exit(sched.tickOnce())
            expect(notices.filter((n) => n.kind === "tick_error").length).toBe(1)
            mode = "ok"
            yield* sched.tickOnce()
            mode = "throw"
            yield* Effect.exit(sched.tickOnce())
          }).pipe(Effect.provide(schedLayer), Effect.runPromise),
        ),
      )
      // Next fire is the next minute boundary plus up to 30s of recurring jitter.
      const again = first + 120_001
      yield* Effect.promise(() =>
        withFakeNow(again, () =>
          Effect.gen(function* () {
            yield* Effect.exit(sched.tickOnce())
            yield* Effect.exit(sched.tickOnce())
          }).pipe(Effect.provide(schedLayer), Effect.runPromise),
        ),
      )
      expect(notices.filter((n) => n.kind === "tick_error").length).toBe(2)
      expect(notices.find((n) => n.kind === "tick_error")?.taskId).toBe("notice-tick")
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  }, 20_000)

  it("emits settle_failed once for a task whose settle throws", async () => {
    const notices: CronNotice[] = []
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: process.cwd(),
        sessionID: "notice-settle",
        isLoading: () => false,
        isKilled: () => false,
        onFire: () => Promise.resolve({ ok: true } as FireOutcome),
        onLoopEnded: () => {
          throw new Error("loop ended hook broke")
        },
        onNotice: (notice) => notices.push(notice),
        dir: process.cwd(),
      })
      const res = yield* sched.armLoop({
        prompt: "settle crash loop",
        delay_seconds: 60,
        reason_length: 0,
        session_id: "notice-settle",
      })
      expect(res).not.toBeNull()
      const id = getSessionCronTasks().find((t) => t.prompt === "settle crash loop")!.id
      const cur = LoopState.getLoopState("notice-settle", "settle crash loop")!
      LoopState.setLoopState({ ...cur, startedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 })
      yield* LoopState.persistLoopState().pipe(Effect.orElseSucceed(() => undefined))
      const fakeNow = res!.scheduledFor + 2000
      yield* Effect.promise(() =>
        withFakeNow(fakeNow, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      yield* Effect.sleep(50)
      expect(notices.filter((n) => n.kind === "settle_failed")).toEqual([
        expect.objectContaining({ kind: "settle_failed", taskId: id }),
      ])
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  }, 20_000)
})
