// A run interrupted while subagents work must leave no running supervisor row and no
// running session_run_state row owned by the dying process, and must not touch rows
// owned by another live process.
import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database as DatabaseLayer } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { testEffect } from "../lib/effect"
import { eq } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { SupervisorRegistryTable } from "@opencode-ai/supervisor/supervisor.sql"
import { SessionRunStateTable } from "../../src/session/run-state.sql"
import { settleInterruptedRun } from "../../src/cli/run-state-settle"

const PROJECT = "proj-run-state-settle"
const MAIN = "ses_run_state_settle_main_00000000000" as SessionID
const CHILD = "ses_run_state_settle_child_0000000000" as SessionID
const OTHER = "ses_run_state_settle_other_0000000000" as SessionID
const SELF = "ins_self"
const PEER = "ins_peer"
const SELF_SUP = "sup-self"
const PEER_SUP = "sup-peer"

function seed() {
  const now = Date.now()
  Database.use((db: any) => {
    db.insert(ProjectTable).values({ id: PROJECT, worktree: "/work", sandboxes: [] }).onConflictDoNothing().run()
    for (const id of [MAIN, CHILD, OTHER]) {
      db.insert(SessionTable)
        .values({ id, project_id: PROJECT, slug: id, directory: "/work", title: id, version: "0.2.0" })
        .onConflictDoNothing()
        .run()
    }
    const row = (session_id: SessionID, supervisor_id: string, mode: string, instance_id: string) => ({
      session_id,
      supervisor_id,
      mode,
      status: "running",
      lifecycle: "ephemeral",
      agent: "general",
      description: supervisor_id,
      context_mode: "full",
      background: true,
      last_turn_time: now,
      time_created: now,
      time_updated: now,
      instance_id,
    })
    db.delete(SupervisorRegistryTable).run()
    db.delete(SessionRunStateTable).run()
    db.insert(SupervisorRegistryTable)
      .values([
        row(MAIN, "main", "main", SELF_SUP),
        row(CHILD, "general-1", "subagent", SELF_SUP),
        row(OTHER, "general-2", "subagent", PEER_SUP),
      ] as any)
      .run()
    db.insert(SessionRunStateTable)
      .values([
        { session_id: MAIN, agent_id: "main", status: "running", owner: SELF, time_created: now, time_updated: now },
        { session_id: CHILD, agent_id: "main", status: "running", owner: SELF, time_created: now, time_updated: now },
        { session_id: OTHER, agent_id: "main", status: "running", owner: PEER, time_created: now, time_updated: now },
      ])
      .run()
  })
}

const registry = () =>
  Database.use((db: any) =>
    db
      .select({
        id: SupervisorRegistryTable.supervisor_id,
        status: SupervisorRegistryTable.status,
        outcome: SupervisorRegistryTable.last_outcome,
        done: SupervisorRegistryTable.time_completed,
      })
      .from(SupervisorRegistryTable)
      .all(),
  ) as Array<{ id: string; status: string; outcome: string | null; done: number | null }>

const runState = (session: SessionID) =>
  Database.use((db: any) =>
    db
      .select({ status: SessionRunStateTable.status })
      .from(SessionRunStateTable)
      .where(eq(SessionRunStateTable.session_id, session))
      .get(),
  ) as { status: string }

const it = testEffect(AppNodeBuilder.build(LayerNode.group([DatabaseLayer.node]), []))

// The settle runs while the process exits, so it leaves its short lock wait on the shared connection. Files that run after
// this one in the same process need the normal wait back.
afterEach(() => {
  Database.Client().$client.run("PRAGMA busy_timeout = 5000")
})

describe("settleInterruptedRun", () => {
  it.effect("settles the main session and the child rows this process owns, and leaves a live peer alone", () =>
    Effect.sync(() => {
    seed()
    settleInterruptedRun({ sessionID: MAIN, owner: SELF, supervisorInstanceID: SELF_SUP, busyTimeoutMs: 100 })
    const rows = registry()
    for (const id of ["main", "general-1"]) {
      const row = rows.find((r) => r.id === id)!
      expect(row.status).toBe("idle")
      expect(row.outcome).toBe("cancelled")
      expect(row.done).not.toBeNull()
    }
    expect(runState(MAIN).status).toBe("idle")
    expect(runState(CHILD).status).toBe("idle")
    expect(rows.find((r) => r.id === "general-2")!.status).toBe("running")
    expect(runState(OTHER).status).toBe("running")
  }))

  it.effect("ends the unfinished message and its pending and running tools, and leaves finished ones", () =>
    Effect.sync(() => {
      seed()
      const message = (id: string, session_id: SessionID, time: object) => ({
        id,
        session_id,
        time_created: 1,
        data: { role: "assistant", time },
      })
      const part = (id: string, message_id: string, session_id: SessionID, state: object) => ({
        id,
        message_id,
        session_id,
        time_created: 1,
        data: { type: "tool", tool: "bash", callID: id, state },
      })
      Database.use((db: any) => {
        db.insert(MessageTable)
          .values([
            message("msg_open", MAIN, { created: 1 }),
            message("msg_done", MAIN, { created: 1, completed: 2 }),
            message("msg_peer", OTHER, { created: 1 }),
          ])
          .run()
        db.insert(PartTable)
          .values([
            part("prt_running", "msg_open", MAIN, { status: "running", input: {}, time: { start: 1 } }),
            part("prt_pending", "msg_open", MAIN, { status: "pending", input: {} }),
            part("prt_peer", "msg_peer", OTHER, { status: "running", input: {}, time: { start: 1 } }),
          ])
          .run()
      })
      settleInterruptedRun({ sessionID: MAIN, owner: SELF, supervisorInstanceID: SELF_SUP, busyTimeoutMs: 100 })
      const get = (table: any, id: string) =>
        Database.use((db: any) => db.select({ data: table.data }).from(table).where(eq(table.id, id)).get()).data
      expect(get(MessageTable, "msg_open").time.completed).toBeGreaterThan(1)
      // /recover offers the turn by this text (tui routes/session/recover.ts).
      expect(get(MessageTable, "msg_open").error.data.message).toBe("interrupted (Hordecode stopped)")
      expect(get(MessageTable, "msg_done")).toEqual({ role: "assistant", time: { created: 1, completed: 2 } })
      expect(get(MessageTable, "msg_peer").time).toEqual({ created: 1 })
      for (const id of ["prt_running", "prt_pending"]) expect(get(PartTable, id).state.error).toBe("Tool execution aborted")
      expect(get(PartTable, "prt_peer").state.status).toBe("running")
    }),
  )
})
