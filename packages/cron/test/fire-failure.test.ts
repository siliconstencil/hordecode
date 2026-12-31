import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Scheduler, layer as schedLayer, type CronNotice, type FireOutcome } from "../src/scheduler"
import { clearSessionCronTasks, getSessionCronTasks, getSessionCronFilePath } from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { getLoopStateFilePath } from "../src/loop-state"
import { mkdtemp, mkdir, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"

const dirs: string[] = []

async function makeDir() {
  const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "noloss-cron-"))
  await mkdir(join(dir, ".hordecode"), { recursive: true })
  dirs.push(dir)
  return dir
}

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

describe("scheduler fire failure handling", () => {
  beforeEach(async () => {
    LoopState.clearAllLoopStates()
    clearSessionCronTasks()
    await rm(getSessionCronFilePath(), { force: true }).catch(() => {})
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
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => {})
  })

  it("keeps a one-shot on failed fire, retries with backoff, then marks it failed at the cap", async () => {
    const dir = await makeDir()
    const notices: CronNotice[] = []
    let fires = 0
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: dir,
        sessionID: "noloss-oneshot",
        isLoading: () => false,
        isKilled: () => false,
        onFire: () => {
          fires++
          return { ok: false, reason: "provider unavailable" } satisfies FireOutcome
        },
        onLoopEnded: () => {},
        onNotice: (notice) => notices.push(notice),
        retryAttempts: 2,
        retryBackoffMs: [1_000, 5_000],
        dir,
      })
      const task = yield* sched.add({
        session_id: "noloss-oneshot",
        cron: "* * * * *",
        prompt: "missed reminder",
        name: "reminder",
        recurring: false,
        durable: false,
      })

      const firstNow = task.createdAt + 300_000
      yield* Effect.promise(() =>
        withFakeNow(firstNow, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      const afterFirst = yield* sched.get(task.id)
      expect(fires).toBe(1)
      expect(afterFirst).not.toBeNull()
      expect(afterFirst!.attempts).toBe(1)
      expect(afterFirst!.lastError).toBe("provider unavailable")
      expect(afterFirst!.retryAt).toBe(firstNow + 1_000)
      expect(afterFirst!.failedAt).toBeUndefined()
      expect(notices.at(-1)?.kind).toBe("retry")
      expect(notices.at(-1)?.message).toContain("attempt 1/2")

      const secondNow = firstNow + 1_001
      yield* Effect.promise(() =>
        withFakeNow(secondNow, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      const afterSecond = yield* sched.get(task.id)
      expect(fires).toBe(2)
      expect(afterSecond).not.toBeNull()
      expect(afterSecond!.attempts).toBe(2)
      expect(afterSecond!.failedAt).toBe(secondNow)
      expect(afterSecond!.retryAt).toBeUndefined()
      expect(notices.at(-1)?.kind).toBe("disabled")
      expect(notices.at(-1)?.message).toBe('Scheduled task "reminder" disabled after 2 failures.')

      const thirdNow = secondNow + 600_000
      yield* Effect.promise(() =>
        withFakeNow(thirdNow, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      expect(fires).toBe(2)
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  }, 20_000)

  it("keeps a recurring schedule intact and records the missed run on failure", async () => {
    const dir = await makeDir()
    const notices: CronNotice[] = []
    let fires = 0
    let nextAfterFailure: number | null = null
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: dir,
        sessionID: "noloss-recurring",
        isLoading: () => false,
        isKilled: () => false,
        onFire: () => {
          fires++
          return { ok: false, reason: "quota exceeded" } satisfies FireOutcome
        },
        onLoopEnded: () => {},
        onNotice: (notice) => notices.push(notice),
        dir,
      })
      const task = yield* sched.add({
        session_id: "noloss-recurring",
        cron: "* * * * *",
        prompt: "every minute",
        name: "minute",
        recurring: true,
        durable: false,
      })

      const firstNow = task.createdAt + 300_000
      yield* Effect.promise(() =>
        withFakeNow(firstNow, () =>
          Effect.gen(function* () {
            yield* sched.tickOnce()
            nextAfterFailure = yield* sched.nextFireTime()
          }).pipe(Effect.provide(schedLayer), Effect.runPromise),
        ),
      )
      const afterFailure = yield* sched.get(task.id)
      expect(fires).toBe(1)
      expect(afterFailure).not.toBeNull()
      expect(afterFailure!.missedCount).toBe(1)
      expect(afterFailure!.lastMissedAt).toBe(firstNow)
      expect(afterFailure!.lastError).toBe("quota exceeded")
      expect(afterFailure!.failedAt).toBeUndefined()
      expect(nextAfterFailure).not.toBeNull()
      expect(nextAfterFailure!).toBeGreaterThan(firstNow)
      expect(notices.at(-1)?.kind).toBe("missed")

      yield* Effect.promise(() =>
        // Just before the next run: a fixed second later was already due when the clock stood at second 59.
        withFakeNow(nextAfterFailure! - 1, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      expect(fires).toBe(1)
      expect(yield* sched.nextFireTime()).toBe(nextAfterFailure)
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  }, 20_000)

  it("stops a loop when the model cannot be resolved", async () => {
    const dir = await makeDir()
    const notices: CronNotice[] = []
    const ended: Array<{ reason: string; prompt: string }> = []
    const program = Effect.gen(function* () {
      const sched = yield* Scheduler
      yield* sched.start({
        workspaceRoot: dir,
        sessionID: "noloss-loop",
        isLoading: () => false,
        isKilled: () => false,
        onFire: () => ({ ok: false, reason: "Model not found: anthropic/missing", stopLoop: true }) satisfies FireOutcome,
        onLoopEnded: (event) => ended.push({ reason: event.reason, prompt: event.prompt }),
        onNotice: (notice) => notices.push(notice),
        dir,
      })
      const arm = yield* sched.armLoop({
        prompt: "keep going",
        delay_seconds: 60,
        reason_length: 0,
        session_id: "noloss-loop",
      })
      expect(arm).not.toBeNull()
      const fakeNow = arm!.scheduledFor + 2_000
      yield* Effect.promise(() =>
        withFakeNow(fakeNow, () => Effect.runPromise(Effect.provide(sched.tickOnce(), schedLayer))),
      )
      expect(yield* sched.get(arm!.id)).toBeNull()
      expect(getSessionCronTasks().find((t) => t.id === arm!.id)).toBeUndefined()
      expect(LoopState.getLoopState("noloss-loop", "keep going")).toBeNull()
      expect(ended).toEqual([{ reason: "error", prompt: "keep going" }])
      expect(notices.at(-1)?.kind).toBe("loop_stopped")
    })
    await Effect.runPromise(Effect.provide(program, schedLayer))
  }, 20_000)
})
