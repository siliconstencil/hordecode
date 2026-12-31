delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { Cause, Effect, Exit, ManagedRuntime } from "effect"

const { AppLayer } = await import("@/effect/app-runtime")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { Session } = await import("@/session/session")
const { TaskRegistry } = await import("@opencode-ai/task/registry")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { RecoverableError } = await import("@opencode-ai/core/tool/recoverable")
const { mkdtempTmp } = await import("../fixture/fixture")

const dir = mkdtempTmp("task-lifecycle-")

const runApp = <A, E>(body: Effect.Effect<A, E, any>) => {
  const rt = ManagedRuntime.make(AppLayer, { memoMap })
  return rt
    .runPromise(
      body.pipe(
        Effect.provide(TaskRegistry.layer),
        Effect.provideService(InstanceRef, {
          directory: dir,
          worktree: dir,
          project: {
            id: ProjectID.global,
            worktree: dir,
            time: { created: Date.now(), updated: Date.now() },
            sandboxes: [],
          },
        }),
        Effect.provideService(WorkspaceRef, undefined),
      ) as Effect.Effect<A, E, never>,
    )
    .finally(() => rt.dispose())
}

const seedProject = Effect.sync(() =>
  Database.use((db) =>
    db
      .insert(ProjectTable)
      .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
      .onConflictDoNothing()
      .run(),
  ),
)

// Task writes are synchronous legacy writes. Under an open Effect-client transaction they
// blocked the JS thread in SQLite's busy handler and died with SQLITE_BUSY. A second
// connection holds the write lock with the writer gate entered and releases from a timer.
const { Database: Native } = await import("bun:sqlite")
const { enter, exit } = await import("@opencode-ai/core/database/writer-gate")
function holdWriteLock(ms: number) {
  const holder = new Native(process.env["HORDECODE_DB"]!)
  holder.run("PRAGMA busy_timeout = 5000")
  holder.run("BEGIN IMMEDIATE")
  enter()
  let released = false
  const release = () => {
    if (released) return
    released = true
    holder.run("COMMIT")
    holder.close()
    exit()
  }
  setTimeout(release, ms)
  return release
}

describe("TaskRegistry writes under an open write transaction", () => {
  it("create, start and done wait for the transaction; concurrent creates get distinct ids", async () => {
    const out = await runApp(
      Effect.gen(function* () {
        yield* seedProject
        const sessions = yield* Session.Service
        const reg = yield* TaskRegistry.Service
        const session = yield* sessions.create({ title: "gate" })
        const release = holdWriteLock(300)
        const started = performance.now()
        const [a, b] = yield* Effect.all(
          [reg.create({ session_id: session.id, summary: "a" }), reg.create({ session_id: session.id, summary: "b" })],
          { concurrency: "unbounded" },
        )
        const createMs = performance.now() - started
        release()
        const release2 = holdWriteLock(300)
        const t0 = performance.now()
        yield* reg.start({ session_id: session.id, id: a.id })
        yield* reg.done({ session_id: session.id, id: a.id })
        const transitionMs = performance.now() - t0
        release2()
        const done = yield* reg.get({ session_id: session.id, id: a.id })
        return { ids: [a.id, b.id].sort(), createMs, transitionMs, status: done?.status }
      }),
    )
    expect(out.ids).toEqual(["T1", "T2"])
    expect(out.createMs).toBeLessThan(3_000)
    expect(out.transitionMs).toBeLessThan(3_000)
    expect(out.status).toBe("done")
  }, 30_000)
})
