import { describe, it, expect } from "bun:test"
import { Effect, Layer, ManagedRuntime } from "effect"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ProjectID } from "@opencode-ai/project/schema"
import type { InstanceContext } from "@opencode-ai/project/instance"

const { Session } = await import("@/session/session")
const { Scheduler } = await import("@opencode-ai/cron")
const { AppLayer } = await import("@/effect/app-runtime")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { Database } = await import("@opencode-ai/core/storage")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")

const run = async <A>(body: (directory: string, sessions: any, sched: any) => Effect.Effect<A, any, any>) => {
  const directory = mkdtempSync(join(tmpdir(), "p7b-bridge-"))
  const instance: InstanceContext = {
    directory,
    worktree: directory,
    project: {
      id: ProjectID.global,
      worktree: directory,
      time: { created: Date.now(), updated: Date.now() },
      sandboxes: [],
    },
  }
  const rt = ManagedRuntime.make(
    Layer.provideMerge(AppLayer, Layer.succeed(InstanceRef, instance)),
    { memoMap: Layer.makeMemoMapUnsafe() },
  )
  try {
    return await rt.runPromise(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const sched = yield* Scheduler.Scheduler
        return yield* body(directory, sessions, sched)
      }).pipe(
        Effect.provideService(InstanceRef, instance),
        Effect.provideService(WorkspaceRef, undefined),
      ),
    )
  } finally {
    await rt.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
}

describe("session cron activation", () => {
  it("binds on Session.activate only; a background Session.get does not steal it", async () => {
    await run((directory, sessions, sched) =>
      Effect.gen(function* () {
        Database.use((db) =>
          db
            .insert(ProjectTable)
            .values({ id: ProjectID.global, worktree: AbsolutePath.make(directory), sandboxes: [] })
            .onConflictDoNothing()
            .run(),
        )
        const a = yield* sessions.create({ directory })
        const b = yield* sessions.create({ directory })

        yield* sessions.activate(b.id)
        expect(yield* sched.activeSessionID()).toBe(b.id)

        // A tool/background read of another root session must not re-bind.
        yield* sessions.get(a.id)
        expect(yield* sched.activeSessionID()).toBe(b.id)

        // The explicit user-turn activation is the only rebind path.
        yield* sessions.activate(a.id)
        expect(yield* sched.activeSessionID()).toBe(a.id)
      }).pipe(Effect.ensuring(sched.stop())),
    )
  })
})
