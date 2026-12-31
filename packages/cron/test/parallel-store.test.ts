import { afterAll, beforeEach, describe, expect, it, setSystemTime } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import os from "os"
import path from "path"
import { Effect } from "effect"
import { Scheduler, layer } from "../src/scheduler"
import {
  addSessionCronTask,
  clearSessionCronTasks,
  getSessionCronTasks,
  persistSessionStore,
  readCronTasks,
  readSessionCronTasks,
  syncSessionStoreFromFile,
  writeSessionCronTasks,
  type CronTask,
} from "../src/cron-task"
import * as LoopState from "../src/loop-state"

const base = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), "cron-parallel-"))
afterAll(() => rm(base, { recursive: true, force: true }))

const session = "ses_parallel"
const task = (id: string): CronTask => ({
  id,
  cron: "*/10 * * * *",
  prompt: `job ${id}`,
  createdAt: Date.now(),
  recurring: true,
  createdBySessionId: session,
})

const run = <A>(body: (scheduler: Scheduler["Service"], dir: string) => Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => mkdtemp(path.join(base, "d-")))
    const scheduler = yield* Scheduler
    yield* scheduler.start({
      workspaceRoot: dir,
      dir,
      sessionID: session,
      isLoading: () => false,
      isKilled: () => false,
      onFire: () => undefined,
      onLoopEnded: () => {},
    })
    const result = yield* body(scheduler, dir)
    yield* scheduler.stop()
    return result
  }).pipe(Effect.provide(layer), Effect.runPromise as never) as unknown as Promise<A>

describe("jobs created at the same moment", () => {
  beforeEach(() => {
    clearSessionCronTasks()
    LoopState.clearAllLoopStates()
  })

  it("a job and a loop created together are both kept while the tick runs", async () => {
    for (let round = 0; round < 15; round++) {
      clearSessionCronTasks()
      LoopState.clearAllLoopStates()
      const names = await run((scheduler) =>
        Effect.gen(function* () {
          yield* Effect.all(
            [
              scheduler.add({ cron: "*/10 * * * *", prompt: "beat", name: "beat", recurring: true, durable: false, session_id: session }),
              scheduler.tickOnce(),
              scheduler.armLoop({ prompt: "wait", name: "wait", delay_seconds: 60, reason_length: 0, session_id: session }),
              scheduler.tickOnce(),
              scheduler.armLoop({ prompt: "wait 2", name: "wait 2", delay_seconds: 60, reason_length: 0, session_id: session }),
            ],
            { concurrency: "unbounded" },
          )
          yield* scheduler.tickOnce()
          return (yield* scheduler.list({ session_id: session })).map((t) => t.name).sort()
        }),
      )
      expect(names).toEqual(["beat", "wait", "wait 2"])
      expect(LoopState.listLoopStates().map((s) => s.prompt).sort()).toEqual(["wait", "wait 2"])
    }
  })

  // The fire time was set after the job was written to its file. A tick in between worked it out itself, and the early
  // pull at :00 and :30 made the new loop fire at once.
  it("a loop armed just before the full hour does not fire at once", async () => {
    try {
      for (let round = 0; round < 15; round++) {
        clearSessionCronTasks()
        LoopState.clearAllLoopStates()
        setSystemTime(new Date("2026-12-31T00:59:58.000Z"))
        const names = await run((scheduler) =>
          Effect.gen(function* () {
            const arm = (name: string) =>
              scheduler.armLoop({ prompt: name, name, delay_seconds: 60, reason_length: 0, session_id: session })
            yield* Effect.all([arm("a"), scheduler.tickOnce(), arm("b"), scheduler.tickOnce(), arm("c")], {
              concurrency: "unbounded",
            })
            yield* scheduler.tickOnce()
            return (yield* scheduler.list({ session_id: session })).map((t) => t.name).sort()
          }),
        )
        expect(names).toEqual(["a", "b", "c"])
      }
    } finally {
      setSystemTime()
    }
  })

  it("durable jobs created together are all kept", async () => {
    const prompts = await run((scheduler, dir) =>
      Effect.gen(function* () {
        yield* Effect.all(
          Array.from({ length: 8 }, (_, i) =>
            scheduler.add({ cron: "*/10 * * * *", prompt: `job ${i}`, recurring: true, durable: true, session_id: session }),
          ),
          { concurrency: "unbounded" },
        )
        return (yield* readCronTasks(dir)).map((t) => t.prompt).sort()
      }),
    )
    expect(prompts).toEqual(Array.from({ length: 8 }, (_, i) => `job ${i}`))
  })

  it("a read of the file that started before the save does not drop the new job", async () => {
    const dir = await mkdtemp(path.join(base, "d-"))
    addSessionCronTask(task("a"))
    await Effect.runPromise(syncSessionStoreFromFile(dir))
    expect(getSessionCronTasks().map((t) => t.id)).toEqual(["a"])
    await Effect.runPromise(persistSessionStore(dir))
    expect((await Effect.runPromise(readSessionCronTasks(dir))).map((t) => t.id)).toEqual(["a"])
  })

  it("saving keeps a job that another process added, and does not bring back one it deleted", async () => {
    const dir = await mkdtemp(path.join(base, "d-"))
    addSessionCronTask(task("a"))
    await Effect.runPromise(persistSessionStore(dir))
    // another horde in the folder removed "a" and added "b"
    await Effect.runPromise(writeSessionCronTasks([task("b")], dir))
    addSessionCronTask(task("c"))
    await Effect.runPromise(persistSessionStore(dir))
    expect((await Effect.runPromise(readSessionCronTasks(dir))).map((t) => t.id).sort()).toEqual(["b", "c"])
  })
})
