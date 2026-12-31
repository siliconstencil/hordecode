import { afterEach, expect, it } from "bun:test"
import { Effect } from "effect"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { clearSessionCronTasks } from "../src/cron-task"
import { Scheduler, layer } from "../src/scheduler"

const dirs: string[] = []
afterEach(async () => {
  clearSessionCronTasks()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// A server started in one folder binds the scheduler there first; a session in another folder moves it.
it("keeps ticking after the scheduler moved to another folder", async () => {
  const [a, b] = await Promise.all([0, 1].map(() => mkdtemp(path.join(tmpdir(), "cron-dir-"))))
  dirs.push(a!, b!)
  let ticks = 0
  await Effect.runPromise(
    Effect.gen(function* () {
      const sched = yield* Scheduler
      const start = (dir: string, sessionID: string, isKilled: () => boolean) =>
        sched.start({
          workspaceRoot: dir,
          dir,
          sessionID,
          isLoading: () => false,
          isKilled,
          onFire: () => ({ ok: true }),
          onLoopEnded: () => {},
        })
      yield* start(a!, "session-a", () => false)
      yield* start(b!, "session-b", () => {
        ticks++
        return true
      })
      yield* Effect.sleep(2500)
      yield* sched.stop()
    }).pipe(Effect.provide(layer)) as Effect.Effect<void>,
  )
  expect(ticks).toBeGreaterThan(0)
}, 10_000)
