delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { Effect, ManagedRuntime } from "effect"

const { AppLayer } = await import("@/effect/app-runtime")
const { Session } = await import("@/session/session")
const { SupervisorRegistryService } = await import("@opencode-ai/supervisor/registry")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { mkdtempTmp } = await import("../fixture/fixture")

const dir = mkdtempTmp("children-visible-")

const run = <A, E, R>(body: Effect.Effect<A, E, R>) => {
  const rt = ManagedRuntime.make(AppLayer, { memoMap })
  return rt
    .runPromise(
      body.pipe(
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

describe("session.children visible filter", () => {
  it(
    "drops runtime-spawned hosts and keeps peer children",
    async () => {
      const result = await run(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const registry = yield* SupervisorRegistryService.Service
          yield* Effect.sync(() =>
            Database.use((db) =>
              db
                .insert(ProjectTable)
                .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
                .onConflictDoNothing()
                .run(),
            ),
          )
          const parent = yield* sessions.create({ title: "visible-parent" })
          const writer = yield* sessions.create({ parentID: parent.id, title: "checkpoint-writer: range" })
          const peer = yield* sessions.create({ parentID: parent.id, title: "peer child" })
          yield* registry.register({
            sessionID: writer.id,
            supervisorID: "checkpoint-writer-1",
            mode: "subagent",
            agent: "checkpoint-writer",
            description: "writer",
            contextMode: "none",
            background: true,
            lifecycle: "ephemeral",
          })
          yield* registry.register({
            sessionID: peer.id,
            supervisorID: peer.id,
            mode: "peer",
            agent: "general",
            description: "peer",
            contextMode: "none",
            background: true,
            lifecycle: "ephemeral",
          })
          const all = yield* sessions.children(parent.id)
          const visible = yield* sessions.children(parent.id, { visible: true })
          return {
            all: all.map((child) => child.id),
            visible: visible.map((child) => child.id),
            writer: writer.id,
            peer: peer.id,
          }
        }),
      )
      expect(result.all.toSorted()).toEqual([result.peer, result.writer].toSorted())
      expect(result.visible).toEqual([result.peer])
    },
    60_000,
  )
})
