import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import { Effect, Exit } from "effect"
import { Scheduler, layer as schedLayer } from "../src/scheduler"
import { getSessionCronTasks, clearSessionCronTasks, getSessionCronFilePath } from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { getLoopStateFilePath } from "../src/loop-state"
import { unlink } from "fs/promises"

// Two tick bodies can overlap: a tick whose async bookkeeping outlives the 1s
// interval, or a manual tickOnce() racing the ticker. `firedThisTick` is a
// per-call local and loop tasks never enter inFlight, so without a claim the
// same due task fires twice.
// Reproduces mimocode scheduler.ts:170 (per-call firedThisTick) and
// :272 (unguarded ticker).

const startSched = (sessionID: string, onFire: (id: string) => void) =>
  Effect.gen(function* () {
    const sched = yield* Scheduler
    yield* sched.stop()
    yield* sched.start({
      workspaceRoot: "/tmp",
      sessionID,
      isLoading: () => false,
      isKilled: () => false,
      onFire: (task) => onFire(task.id),
      onLoopEnded: () => {},
    })
    return sched
  })

const stopSched = Effect.gen(function* () {
  const sched = yield* Scheduler
  yield* sched.stop()
})

describe("scheduler tick reentrancy", () => {
  beforeEach(async () => {
    LoopState.clearAllLoopStates()
    clearSessionCronTasks()
    await unlink(getSessionCronFilePath()).catch(() => {})
    await unlink(getLoopStateFilePath()).catch(() => {})
    await unlink(getSessionCronFilePath(process.cwd())).catch(() => {})
    await unlink(getLoopStateFilePath(process.cwd())).catch(() => {})
  })

  afterEach(async () => {
    await Effect.runPromise(Effect.provide(stopSched, schedLayer) as any)
  })

  it("two concurrent tickOnce calls fire a due one-shot task once", async () => {
    const fires: string[] = []
    const program = Effect.gen(function* () {
      const sched = yield* startSched("reentrancy-shot", (id) => fires.push(id))
      const task = yield* sched.add({
        session_id: "reentrancy-shot",
        cron: "* * * * *",
        prompt: "reentrancy one-shot",
        recurring: false,
        durable: false,
      })

      const origNow = Date.now
      const fakeNow = task.createdAt + 300_000
      // @ts-ignore
      Date.now = () => fakeNow
      try {
        yield* Effect.all([sched.tickOnce(), sched.tickOnce()], { concurrency: "unbounded" })
      } finally {
        Date.now = origNow
      }

      expect(fires.filter((id) => id === task.id).length).toBe(1)
      expect(getSessionCronTasks().find((t) => t.id === task.id)).toBeUndefined()
    })
    await Effect.runPromise(Effect.provide(program, schedLayer) as any)
  })

  it("two concurrent tickOnce calls fire a due loop task once", async () => {
    const fires: string[] = []
    const program = Effect.gen(function* () {
      const sched = yield* startSched("reentrancy-loop", (id) => fires.push(id))
      const arm = yield* sched.armLoop({
        prompt: "reentrancy loop",
        delay_seconds: 60,
        reason_length: 0,
        session_id: "reentrancy-loop",
      })
      expect(arm).not.toBeNull()

      const origNow = Date.now
      const fakeNow = arm!.scheduledFor + 2_000
      // @ts-ignore
      Date.now = () => fakeNow
      try {
        yield* Effect.all([sched.tickOnce(), sched.tickOnce()], { concurrency: "unbounded" })
      } finally {
        Date.now = origNow
      }

      expect(fires.filter((id) => id === arm!.id).length).toBe(1)
    })
    await Effect.runPromise(Effect.provide(program, schedLayer) as any)
  })

  it("a slow onFire with the real ticker fires a loop task once", async () => {
    const fires: string[] = []
    const program = Effect.gen(function* () {
      const sched = yield* startSched("reentrancy-slow", (id) => {
        fires.push(id)
        // Sync busy-wait longer than the 1s tick interval. Use performance.now
        // so the test's faked Date.now clock cannot end the wait instantly.
        const end = performance.now() + 1_200
        while (performance.now() < end) {}
      })
      const arm = yield* sched.armLoop({
        prompt: "reentrancy slow loop",
        delay_seconds: 60,
        reason_length: 0,
        session_id: "reentrancy-slow",
      })
      expect(arm).not.toBeNull()

      const origNow = Date.now
      const fakeNow = arm!.scheduledFor + 2_000
      // @ts-ignore
      Date.now = () => fakeNow
      try {
        yield* Effect.sleep(2_500)
      } finally {
        Date.now = origNow
      }

      expect(fires.filter((id) => id === arm!.id).length).toBe(1)
    })
    await Effect.runPromise(Effect.provide(program, schedLayer) as any)
  }, 10_000)

  // The claim was released only on
  // normal exits, so a throwing onFire stranded the loop as permanently in-flight.
  it("releases the in-flight claim when onFire throws so the next tick retries", async () => {
    const fires: string[] = []
    const program = Effect.gen(function* () {
      const sched = yield* startSched("reentrancy-throw", (id) => {
        fires.push(id)
        if (fires.length === 1) throw new Error("onFire boom")
      })
      const arm = yield* sched.armLoop({
        prompt: "reentrancy throwing loop",
        delay_seconds: 60,
        reason_length: 0,
        session_id: "reentrancy-throw",
      })
      expect(arm).not.toBeNull()

      const origNow = Date.now
      const fakeNow = arm!.scheduledFor + 2_000
      // @ts-ignore
      Date.now = () => fakeNow
      try {
        const first = yield* Effect.exit(sched.tickOnce())
        expect(Exit.isFailure(first)).toBe(true)
        expect(fires.filter((id) => id === arm!.id).length).toBe(1)

        // The failed tick must not leave the task claimed: the next tick sees
        // it due again and fires it instead of skipping it forever.
        const second = yield* Effect.exit(sched.tickOnce())
        expect(Exit.isSuccess(second)).toBe(true)
        expect(fires.filter((id) => id === arm!.id).length).toBe(2)
      } finally {
        Date.now = origNow
      }
    })
    await Effect.runPromise(Effect.provide(program, schedLayer) as any)
  })
})
