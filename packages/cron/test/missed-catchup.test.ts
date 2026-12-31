import { describe, it, expect, beforeEach } from "bun:test"
import { Effect } from "effect"
import { Scheduler, layer as schedLayer, type CronNotice } from "../src/scheduler"
import {
  clearSessionCronTasks,
  findMissedRecurringRuns,
  getSessionCronFilePath,
  readCronTasks,
  writeCronTasks,
  type CronTask,
} from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { getLoopStateFilePath } from "../src/loop-state"
import { unlink, rm, mkdir } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mkdtempSync } from "fs"

const mkTmpDir = () => mkdtempSync(join(tmpdir(), "cron-catchup-"))

describe("missed recurring catch-up", () => {
  beforeEach(async () => {
    LoopState.clearAllLoopStates()
    clearSessionCronTasks()
    await unlink(getSessionCronFilePath()).catch(() => {})
    await unlink(getLoopStateFilePath()).catch(() => {})
    await unlink(getSessionCronFilePath(process.cwd())).catch(() => {})
    await unlink(getLoopStateFilePath(process.cwd())).catch(() => {})
  })

  it("findMissedRecurringRuns returns the most recent missed run inside the window", () => {
    const now = Date.UTC(2026, 0, 15, 12, 0, 30)
    const task: CronTask = {
      id: "recurring-many",
      cron: "* * * * *",
      prompt: "catch up helper",
      createdAt: now - 10 * 60_000,
      recurring: true,
      durable: true,
    }
    const runs = findMissedRecurringRuns([task], now)
    expect(runs.length).toBe(1)
    expect(runs[0]?.withinWindow).toBe(true)
    expect(runs[0]?.missedAt).toBe(Date.UTC(2026, 0, 15, 12, 0, 0))
  })

  it("start fires one catch-up for a missed recurring job and emits a visible notice", async () => {
    const fired: string[] = []
    const notices: CronNotice[] = []
    const dir = mkTmpDir()
    const startedAt = Date.now()
    await mkdir(join(dir, ".hordecode"), { recursive: true }).catch(() => {})
    await Effect.runPromise(
      writeCronTasks(
        [
          {
            id: "recurring-missed-1",
            cron: "* * * * *",
            prompt: "catch up missed runs",
            createdAt: startedAt - 10 * 60_000,
            recurring: true,
            durable: true,
          },
        ],
        dir,
      ),
    )
    try {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const sched = yield* Scheduler
            yield* sched.start({
              workspaceRoot: dir,
              sessionID: "catchup-session",
              isLoading: () => false,
              isKilled: () => false,
              onFire: (task) => fired.push(task.id),
              onLoopEnded: () => {},
              onNotice: (notice) => notices.push(notice),
              dir,
            })
            yield* sched.tickOnce()
            const catchUps = notices.filter((notice) => notice.kind === "catch_up")
            expect(catchUps.length).toBe(1)
            expect(catchUps[0]?.taskId).toBe("recurring-missed-1")
            expect(catchUps[0]?.message).toContain("one catch-up")
            const stored = yield* readCronTasks(dir)
            const task = stored.find((task) => task.id === "recurring-missed-1")
            expect(task).toBeDefined()
            expect(task?.lastFiredAt).toBeGreaterThanOrEqual(startedAt)
            yield* sched.stop()
          }),
          schedLayer,
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    expect(fired).toEqual(["recurring-missed-1"])
  })

  it("start skips a recurring job whose most recent missed run is older than 7 days", async () => {
    const fired: string[] = []
    const notices: CronNotice[] = []
    const dir = mkTmpDir()
    const startedAt = Date.now()
    const target = new Date(startedAt - 10 * 24 * 60 * 60 * 1000)
    const targetDay = Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate())
    const cron = `0 0 ${target.getUTCDate()} ${target.getUTCMonth() + 1} *`
    await mkdir(join(dir, ".hordecode"), { recursive: true }).catch(() => {})
    await Effect.runPromise(
      writeCronTasks(
        [
          {
            id: "recurring-stale-1",
            cron,
            timezone: "UTC",
            prompt: "stale missed run",
            createdAt: targetDay - 30 * 24 * 60 * 60 * 1000,
            recurring: true,
            durable: true,
          },
        ],
        dir,
      ),
    )
    try {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const sched = yield* Scheduler
            yield* sched.start({
              workspaceRoot: dir,
              sessionID: "stale-session",
              isLoading: () => false,
              isKilled: () => false,
              onFire: (task) => fired.push(task.id),
              onLoopEnded: () => {},
              onNotice: (notice) => notices.push(notice),
              dir,
            })
            yield* sched.tickOnce()
            const stored = yield* readCronTasks(dir)
            const task = stored.find((task) => task.id === "recurring-stale-1")
            expect(task).toBeDefined()
            expect(task?.lastFiredAt).toBeGreaterThanOrEqual(startedAt)
            yield* sched.stop()
          }),
          schedLayer,
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    expect(fired).toEqual([])
    expect(notices.filter((notice) => notice.kind === "catch_up")).toEqual([])
  })

  it("start fires a missed durable one-shot once on reopen and removes it", async () => {
    const fired: string[] = []
    const dir = mkTmpDir()
    const startedAt = Date.now()
    await mkdir(join(dir, ".hordecode"), { recursive: true }).catch(() => {})
    await Effect.runPromise(
      writeCronTasks(
        [
          {
            id: "oneshot-missed-1",
            cron: "* * * * *",
            prompt: "missed one shot",
            createdAt: startedAt - 10 * 60_000,
            recurring: false,
            durable: true,
          },
        ],
        dir,
      ),
    )
    try {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const sched = yield* Scheduler
            yield* sched.start({
              workspaceRoot: dir,
              sessionID: "oneshot-session",
              isLoading: () => false,
              isKilled: () => false,
              onFire: (task) => fired.push(task.id),
              onLoopEnded: () => {},
              dir,
            })
            yield* sched.tickOnce()
            const stored = yield* readCronTasks(dir)
            expect(stored.find((task) => task.id === "oneshot-missed-1")).toBeUndefined()
            yield* sched.stop()
          }),
          schedLayer,
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    expect(fired).toEqual(["oneshot-missed-1"])
  })
})

describe("catch-up notice is written when the fire starts", () => {
  it("a catch-up queued behind a fire that never finishes is not announced", async () => {
    const fired: string[] = []
    const notices: CronNotice[] = []
    const dir = mkTmpDir()
    const now = Date.now()
    await mkdir(join(dir, ".hordecode"), { recursive: true }).catch(() => {})
    const job = (id: string) => ({
      id,
      cron: "* * * * *",
      prompt: id,
      createdAt: now - 10 * 60_000,
      recurring: true,
      durable: true,
    })
    await Effect.runPromise(writeCronTasks([job("first"), job("second")], dir))
    try {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const sched = yield* Scheduler
            yield* sched.start({
              workspaceRoot: dir,
              sessionID: "f1-session",
              isLoading: () => false,
              isKilled: () => false,
              // The first fire is still running when the headless process exits.
              onFire: (task) => {
                fired.push(task.id)
                return new Promise(() => {})
              },
              onLoopEnded: () => {},
              onNotice: (notice) => notices.push(notice),
              dir,
            })
            yield* sched.stop()
          }),
          schedLayer,
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    expect(fired).toEqual(["first"])
    const catchUps = notices.filter((n) => n.kind === "catch_up").map((n) => n.taskId)
    expect(catchUps).toEqual(["first"])
  })
})
