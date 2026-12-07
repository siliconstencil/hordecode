// A spawned child session inherits its tree root's permission ceilings and working
// directory. The parent is a real Session in the live Session service; the child is
// created by the real Supervisor.spawn, so this exercises the production spawn path.
delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { mkdirSync } from "node:fs"
import path from "path"
import { Effect, ManagedRuntime } from "effect"
import type { SessionID } from "@opencode-ai/core/session/schema"

const { AppLayer } = await import("@/effect/app-runtime")
const { Session } = await import("@opencode-ai/core/session")
const { SessionCwd } = await import("@opencode-ai/core/tool/session-cwd")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { Supervisor } = await import("@opencode-ai/supervisor/spawn")
const { spawnRef } = await import("@opencode-ai/supervisor/spawn-ref")
const { mkdtempTmp } = await import("../fixture/fixture")

const dir = mkdtempTmp("supervisor-test-inherit-")
const sub = path.join(dir, "sub")
mkdirSync(sub, { recursive: true })

const bindSupervisorRef = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const supervisor = yield* Supervisor.Service
    const prev = spawnRef.current
    spawnRef.current = supervisor
    return yield* body.pipe(Effect.ensuring(Effect.sync(() => void (spawnRef.current = prev))))
  })

const run = <A, E, R>(body: Effect.Effect<A, E, R>) => {
  const rt = ManagedRuntime.make(AppLayer, { memoMap })
  return rt
    .runPromise(
      bindSupervisorRef(body).pipe(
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

const ensureProject = Effect.sync(() =>
  Database.use((db) =>
    db
      .insert(ProjectTable)
      .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
      .onConflictDoNothing()
      .run(),
  ),
)

const spawnChild = (sessionID: SessionID) =>
  Effect.gen(function* () {
    const supervisor = yield* Supervisor.Service
    return yield* supervisor.spawn({
      mode: "subagent",
      sessionID,
      agentType: "explore",
      description: "tree inheritance probe",
      task: "noop probe",
      context: "none",
      tools: [],
      background: true,
      lifecycle: "ephemeral",
    })
  })

const permissionScenario = Effect.gen(function* () {
  const sessions = yield* Session.Service
  yield* ensureProject
  const parentRule = { permission: "bash", pattern: "*", action: "deny" as const }
  const externalRule = { permission: "external_directory", pattern: `${dir}/outside/*`, action: "deny" as const }
  const agentOnlyRule = { permission: "read", pattern: "*", action: "allow" as const }
  const parent = yield* sessions.create({
    title: "parent",
    permission: [parentRule, externalRule, agentOnlyRule],
  })
  const child = yield* spawnChild(parent.id)
  const info = yield* sessions.get(child.sessionID)
  return { childPermission: info.permission ?? [] }
})

const cwdScenario = Effect.gen(function* () {
  const sessions = yield* Session.Service
  yield* ensureProject
  const parent = yield* sessions.create({ title: "cwd parent" })
  SessionCwd.set(parent.id, sub)
  const child = yield* spawnChild(parent.id)
  return { expected: sub, actual: SessionCwd.get(child.sessionID, dir) }
})

describe("child inherits the tree root", () => {
  it("copies the parent session's deny and external_directory rules", async () => {
    const r = await run(permissionScenario)
    expect(r.childPermission).toContainEqual({ permission: "bash", pattern: "*", action: "deny" })
    expect(r.childPermission).toContainEqual({
      permission: "external_directory",
      pattern: `${dir}/outside/*`,
      action: "deny",
    })
    // A plain allow is agent-local and must not be copied into the child session.
    expect(r.childPermission).not.toContainEqual({ permission: "read", pattern: "*", action: "allow" })
  })

  it("seeds the child session cwd from the parent's changed directory", async () => {
    const r = await run(cwdScenario)
    expect(r.actual).toBe(r.expected)
  })
})
