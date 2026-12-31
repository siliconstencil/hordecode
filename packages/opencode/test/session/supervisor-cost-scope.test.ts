// Supervisor status/wait report the child's own cost (its subtree), the same
// scope as the completion notification (supervisor spawn.ts spawnNotificationContent),
// and the whole session-tree ledger separately as tree_cost.
import { describe, expect, it } from "bun:test"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import { Session } from "@opencode-ai/core/session"
import { Database } from "@opencode-ai/core/storage"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { SupervisorWaiter } from "@opencode-ai/supervisor/waiter"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { SupervisorTool } from "../../src/tool/supervisor"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Bus } from "@opencode-ai/bus"
import { Inbox } from "@opencode-ai/inbox"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { run, ensureProject, ctxFor } from "../supervisor/supervisor-harness"

const setCost = (id: string, cost: number) =>
  Effect.sync(() => Database.use((db) => db.run(sql`UPDATE session SET cost = ${cost} WHERE id = ${id}`)))

describe("supervisor status/wait cost scope", () => {
  it("cost is the child's subtree, tree_cost is the whole session tree", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* ensureProject
        const sessions = yield* Session.Service
        const registry = yield* SupervisorRegistryService.Service
        const main = yield* sessions.create({ title: "cost main" })
        const child = yield* sessions.create({ title: "cost child", parentID: main.id })
        const grandchild = yield* sessions.create({ title: "cost grandchild", parentID: child.id })
        const sibling = yield* sessions.create({ title: "cost sibling", parentID: main.id })
        yield* setCost(main.id, 0.3)
        yield* setCost(child.id, 0.05)
        yield* setCost(grandchild.id, 0.02)
        yield* setCost(sibling.id, 0.4)

        yield* registry.register({
          sessionID: child.id as SessionID,
          supervisorID: "general-1",
          mode: "subagent",
          parentSupervisorID: "main",
          agent: "general",
          description: "cost child",
          contextMode: "none",
          background: true,
          lifecycle: "ephemeral",
        })
        yield* registry.updateStatus(child.id as SessionID, "general-1", { status: "idle" })

        const def = yield* (yield* SupervisorTool).init()
        const ctx = ctxFor(main.id as SessionID, "main")
        const status = yield* def.execute({ operation: { action: "status", supervisor_id: "general-1" } } as never, ctx)
        const waited = yield* def.execute(
          { operation: { action: "wait", supervisor_id: "general-1", timeout_ms: 1_000 } } as never,
          ctx,
        )
        return { status: JSON.parse(status.output), waited: JSON.parse(waited.output) }
      }),
      Layer.mergeAll(
        Bus.layer,
        Inbox.layer,
        SupervisorWaiter.layer,
        Layer.mock(TaskRegistry.Service, {}) as Layer.Layer<any, never, never>,
        Layer.mock(SessionCheckpoint.Service, {}) as Layer.Layer<any, never, never>,
      ),
    )

    // child 0.05 + its own helper 0.02; never the parent (0.3) or the sibling (0.4)
    expect(out.status.cost).toBe(0.07)
    expect(out.waited.cost).toBe(0.07)
    // budget ledger: root + every subagent
    expect(out.status.tree_cost).toBe(0.77)
    expect(out.waited.tree_cost).toBe(0.77)
  }, 60_000)
})
