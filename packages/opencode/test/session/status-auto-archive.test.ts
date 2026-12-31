// Auditability: no child session is archived when it goes idle. A peer child and a
// finished subagent child both stay listed so the work behind them stays reachable.
delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { Effect, ManagedRuntime } from "effect"

const { AppLayer } = await import("@/effect/app-runtime")
const { Session } = await import("@/session/session")
const { SessionStatus } = await import("@/session/status")
const { SupervisorRegistryService } = await import("@opencode-ai/supervisor/registry")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { SessionTable } = await import("@opencode-ai/core/session/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { mkdtempTmp } = await import("../fixture/fixture")
const { eq } = await import("drizzle-orm")

const dir = mkdtempTmp("session-status-auto-archive-")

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

const archivedAt = (sessionID: string) =>
  Database.use((db) =>
    db
      .select({ archived: SessionTable.time_archived })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID as never))
      .get(),
  ) as { archived: number | null } | undefined

describe("session status idle keeps children", () => {
  it("keeps a peer child and a finished subagent child visible", async () => {
    const ids = await run(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const registry = yield* SupervisorRegistryService.Service
        const status = yield* SessionStatus.Service
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .insert(ProjectTable)
              .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
              .onConflictDoNothing()
              .run(),
          ),
        )
        const root = yield* sessions.create({ title: "root" })
        const peer = yield* sessions.create({ parentID: root.id, title: "peer child" })
        const subagent = yield* sessions.create({ parentID: root.id, title: "subagent child" })
        yield* registry.register({
          sessionID: peer.id,
          supervisorID: peer.id,
          mode: "peer",
          agent: "general",
          description: "peer child",
          contextMode: "none",
          background: true,
          lifecycle: "persistent",
        })
        yield* registry.register({
          sessionID: subagent.id,
          supervisorID: "general-1",
          mode: "subagent",
          agent: "general",
          description: "subagent child",
          contextMode: "none",
          background: false,
          lifecycle: "ephemeral",
        })
        for (const session of [peer, subagent]) {
          yield* status.set(session.id, { type: "busy" })
          yield* status.set(session.id, { type: "idle" })
        }
        return { peerID: peer.id, subagentID: subagent.id }
      }),
    )

    await Bun.sleep(150)

    expect(archivedAt(ids.peerID)?.archived ?? null).toBeNull()
    expect(archivedAt(ids.subagentID)?.archived ?? null).toBeNull()
  }, 30_000)
})
