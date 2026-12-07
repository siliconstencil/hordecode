import { test, expect } from "bun:test"
import { Cause, Effect, Exit, ManagedRuntime } from "effect"
import { sql } from "drizzle-orm"
import { createHash } from "node:crypto"
import { AppNodeBuilderV1 } from "@/effect/app-node-builder-v1"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { WorkflowNode } from "@/effect/supervisor-node"
import { Database } from "@opencode-ai/core/storage"
import { Database as DatabaseNode } from "@opencode-ai/core/database/database"
import { Permission } from "@/permission"
import { SessionID } from "@/session/schema"
import { WorkflowRuntime } from "@opencode-ai/workflow/runtime"
import { WorkflowPersistence } from "@opencode-ai/workflow/persistence"

const compiled = AppNodeBuilderV1.build(
  LayerNode.group([Permission.node, DatabaseNode.node, WorkflowNode]),
)

// Regression: a persisted script whose meta.permissions no longer passes
// validation must surface the validation message on resume, not fall through to
// the raw-script path and fail in the guest as a SyntaxError. The session row is
// irrelevant to the parse gate, so the test inserts the run row directly.
test("resume rejects a persisted script with invalid meta.permissions", async () => {
  const app = ManagedRuntime.make(compiled)
  try {
    await app.runPromise(
      Effect.gen(function* () {
        yield* Effect.sync(() => Database.use((db) => db.run(sql`PRAGMA foreign_keys = OFF`)))
        const runID = "wf_resumeinvalidmeta"
        const script =
          'export const meta = { name: "bad", description: "bad", permissions: [{ nope: true }] };\nreturn 1'
        const scriptSha = createHash("sha256").update(script).digest("hex")
        yield* WorkflowPersistence.recordStart({
          runID,
          sessionID: SessionID.make("ses-resume-invalid-meta"),
          name: "bad",
          parentSupervisorID: "main",
          scriptSha,
        })
        yield* WorkflowPersistence.writeScript(runID, script)
        const runtime = yield* WorkflowRuntime.Service
        const exit = yield* runtime.resume({ runID }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (!Exit.isFailure(exit)) return
        const die = exit.cause.reasons.find(Cause.isDieReason)
        expect(die).toBeDefined()
        expect(String(die?.defect)).toContain("meta.permissions")
      }),
    )
  } finally {
    await app.dispose()
  }
})
