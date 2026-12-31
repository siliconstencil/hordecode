import { expect } from "bun:test"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import path from "node:path"
import { ProviderID, ModelID } from "@opencode-ai/core/provider/schema"
import { Database } from "@opencode-ai/core/storage"
import { InboxTable } from "@opencode-ai/inbox/inbox.sql"
import { eq } from "drizzle-orm"
import { Session } from "@/session/session"
import { WorkflowRuntime } from "@opencode-ai/workflow/runtime"
import { provideTmpdirServer } from "../fixture/fixture"
import { itWorkflow as it, providerCfg } from "../lib/tool-cost-harness"

const ref = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }

const until = (done: () => boolean, ms: number) =>
  Effect.gen(function* () {
    const end = Date.now() + ms
    while (!done() && Date.now() < end) yield* Effect.sleep("25 millis")
    return done()
  })

// A subagent owns its child session, so a cancel addressed to the workflow's session reached nobody: the step's shell
// command ran on and its result was counted as a success.
const run = (options: string, stop: "cancel" | "timeout") =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const runtime = yield* WorkflowRuntime.Service
      const session = yield* Session.Service
      const parent = yield* session.create({
        title: "wf cancel",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const started = path.join(dir, "started.txt")
      const late = path.join(dir, "late.txt")
      yield* llm.tool("bash", { command: `touch ${started}; sleep 3; touch ${late}`, description: "slow step" })
      yield* llm.text("done")
      const { runID } = yield* runtime.start({
        script: [
          `export const meta = { name: "t", description: "d" }`,
          `const value = await agent("slow", ${options})`,
          `return { value, failed: value === null }`,
        ].join("\n"),
        sessionID: parent.id,
        parentSupervisorID: "main",
        model: ref,
      })
      expect(yield* until(() => existsSync(started), 15_000)).toBe(true)
      if (stop === "cancel") yield* runtime.cancel({ runID })
      const outcome = yield* runtime.wait({ runID })
      expect(outcome.status).toBe(stop === "cancel" ? "cancelled" : "completed")
      expect(yield* until(() => existsSync(late), 4_000)).toBe(false)
      const status = yield* runtime.status({ runID })
      expect(status).toMatchObject({ running: 0, succeeded: 0 })
      if (stop === "timeout") {
        expect(status.timedOut).toBe(1)
        // Documented as null; it arrived as undefined, so `=== null` in a script never saw a failed step.
        expect(outcome).toMatchObject({ result: { value: null, failed: true } })
        // The completion message alone told the caller nothing about the failed step.
        const notice = () =>
          Database.use((db) =>
            db.select({ content: InboxTable.content }).from(InboxTable).where(eq(InboxTable.receiver_session_id, parent.id)).all(),
          ).map((row) => row.content)
        expect(yield* until(() => notice().length > 0, 3_000)).toBe(true)
        expect(JSON.stringify(notice())).toContain(`Workflow completed. run_id: ${runID}. Failed steps: 1 (1 timed out)`)
      }
    }),
    { git: true, config: providerCfg },
  )

it.live("cancel stops the command of the running step", () => run("{}", "cancel"), 40_000)
it.live("a step that times out stops too", () => run("{ timeoutMs: 1500 }", "timeout"), 40_000)
