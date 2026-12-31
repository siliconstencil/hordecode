// Product-composition check (AppLayer database, one shared connection): register and updateStatus write their registry row inside the EventV2 `commit` hook when
// the durable event service is present. The hook runs inside the Effect-client transaction
// that appends the event (writer gate active). A legacy write there waited on its own
// transaction (10 s gate deadline), then on the lock it holds (5 s busy handler), and the
// event commit retried without end. The row must land at once.
delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { Effect, Exit, Layer, ManagedRuntime } from "effect"

const { AppLayer } = await import("@/effect/app-runtime")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { Session } = await import("@/session/session")
const { EventV2 } = await import("@opencode-ai/core/event")
const { Bus } = await import("@opencode-ai/bus")
const { SupervisorRegistryService } = await import("@opencode-ai/supervisor")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { mkdtempTmp } = await import("../fixture/fixture")

const dir = mkdtempTmp("commit-hook-")

describe("registry writes inside the EventV2 commit hook", () => {
  it("register and updateStatus land without waiting on their own transaction", async () => {
    const rt = ManagedRuntime.make(AppLayer, { memoMap })
    const registry = SupervisorRegistryService.layer.pipe(Layer.provide(Layer.mergeAll(Bus.layer, EventV2.layer)))
    try {
      const out = await rt.runPromise(
        Effect.gen(function* () {
          Database.use((db) =>
            db
              .insert(ProjectTable)
              .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
              .onConflictDoNothing()
              .run(),
          )
          const sessions = yield* Session.Service
          const session = yield* sessions.create({ title: "commit hook" })
          const reg = yield* SupervisorRegistryService.Service
          const t0 = performance.now()
          const registered = yield* reg
            .register({
              sessionID: session.id,
              supervisorID: "general-1",
              mode: "subagent",
              agent: "general",
              description: "commit hook",
              contextMode: "none",
              background: true,
              lifecycle: "ephemeral",
            })
            .pipe(Effect.timeout("20 seconds"), Effect.exit)
          const registerMs = performance.now() - t0
          const t1 = performance.now()
          const updated = yield* reg
            .updateStatus(session.id, "general-1", { status: "running" })
            .pipe(Effect.timeout("20 seconds"), Effect.exit)
          const updateMs = performance.now() - t1
          const row = yield* reg.get(session.id, "general-1")
          return { registered: Exit.isSuccess(registered), registerMs, updated: Exit.isSuccess(updated), updateMs, status: row?.status }
        }).pipe(
          Effect.provide(registry),
          Effect.provideService(InstanceRef, {
            directory: dir,
            worktree: dir,
            project: { id: ProjectID.global, worktree: dir, time: { created: Date.now(), updated: Date.now() }, sandboxes: [] },
          }),
          Effect.provideService(WorkspaceRef, undefined),
        ) as Effect.Effect<any, never, never>,
      )
      console.log(`[commit-hook] ${JSON.stringify(out)}`)
      expect(out.registered).toBe(true)
      expect(out.updated).toBe(true)
      expect(out.status).toBe("running")
      expect(out.registerMs).toBeLessThan(1_000)
      expect(out.updateMs).toBeLessThan(1_000)
    } finally {
      await rt.dispose()
    }
  }, 60_000)
})
