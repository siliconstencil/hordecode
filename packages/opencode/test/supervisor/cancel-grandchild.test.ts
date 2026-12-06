import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Session } from "@opencode-ai/core/session"
import { Supervisor } from "@opencode-ai/supervisor/spawn"
import { spawnRef } from "@opencode-ai/supervisor/spawn-ref"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { ensureProject, run } from "./supervisor-harness"

describe("supervisor cancel cascade", () => {
  it("cancels a running grandchild when its child supervisor is cancelled", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* ensureProject
        const sessions = yield* Session.Service
        const registry = yield* SupervisorRegistryService.Service
        const supervisor = yield* Supervisor.Service
        const previous = spawnRef.current
        spawnRef.current = supervisor
        return yield* Effect.gen(function* () {
          const root = yield* sessions.create({ title: "supcancel root" })
          const child = yield* sessions.create({ parentID: root.id, title: "supcancel child" })
          const grandchild = yield* sessions.create({ parentID: child.id, title: "supcancel grandchild" })

          yield* registry.register({
            sessionID: child.id,
            supervisorID: "general-1",
            mode: "subagent",
            parentSupervisorID: "main",
            agent: "general",
            description: "supcancel child",
            contextMode: "none",
            background: true,
            lifecycle: "ephemeral",
          })
          yield* registry.updateStatus(child.id, "general-1", { status: "running" })
          yield* registry.register({
            sessionID: grandchild.id,
            supervisorID: "general-2",
            mode: "subagent",
            parentSupervisorID: "general-1",
            agent: "general",
            description: "supcancel grandchild",
            contextMode: "none",
            background: true,
            lifecycle: "ephemeral",
          })
          yield* registry.updateStatus(grandchild.id, "general-2", { status: "running" })
          yield* registry.register({
            sessionID: grandchild.id,
            supervisorID: "general-3",
            mode: "peer",
            parentSupervisorID: "general-1",
            agent: "general",
            description: "supcancel peer grandchild",
            contextMode: "none",
            background: false,
            lifecycle: "ephemeral",
          })
          yield* registry.updateStatus(grandchild.id, "general-3", { status: "running" })

          yield* supervisor.cancel(child.id, "general-1", "graceful")

          const row = yield* registry.get(grandchild.id, "general-2")
          const peerRow = yield* registry.get(grandchild.id, "general-3")
          return { outcome: row?.lastOutcome, peerOutcome: peerRow?.lastOutcome }
        }).pipe(Effect.ensuring(Effect.sync(() => void (spawnRef.current = previous))))
      }),
    )
    expect(out.outcome).toBe("cancelled")
    expect(out.peerOutcome).toBe("cancelled")
  })
})
