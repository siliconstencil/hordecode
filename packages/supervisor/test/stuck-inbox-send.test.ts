// Stuck scan notification behavior:
//
// (a) a stuck CHILD produces one inbox row to its live parent supervisor and a
//     toast scoped to the parent (owning) session;
// (b) a dead parent receiver rejects the inbox row while the stuck row and
//     scoped toast still happen;
// (c) a stuck ROOT records the event and scopes its toast to itself;
// (d) repeated scans keep one unresolved row and one notification;
// (e) system-spawned agents keep diagnostic rows without user notifications.

import "./preload"
import { beforeEach, describe, expect, test } from "bun:test"
import { Duration, Effect, Layer, ManagedRuntime } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { Bus } from "@opencode-ai/bus"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { SupervisorRegistryTable, SupervisorStuckEventTable } from "../src/supervisor.sql"
import { Service, layer } from "../src/registry"
import { SupervisorStuck } from "../src/events"
import { attachWith } from "@opencode-ai/core/effect/run-service"
import type { InstanceContext } from "@opencode-ai/project/instance"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { eq, sql } from "drizzle-orm"
import { InboxTable } from "@opencode-ai/inbox/inbox.sql"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"

const PROJECT = "proj_stuck_scan_notify"

const TEST_INSTANCE: InstanceContext = {
  directory: "/tmp/sv-stuck-scan-notify",
  worktree: "/tmp/sv-stuck-scan-notify",
  project: { id: PROJECT as never, worktree: "/tmp/sv-stuck-scan-notify", time: { created: 1, updated: 1 }, sandboxes: [] },
}

const busEvents: Array<{ type: string; properties: unknown }> = []
const busLayer = Layer.succeed(Bus.Service, {
  publish: (def: any, properties: unknown) =>
    Effect.sync(() => {
      busEvents.push({ type: def.type, properties })
    }),
  subscribe: () => ({}) as any,
  subscribeAll: () => ({}) as any,
  subscribeCallback: () => Effect.succeed(() => {}),
  subscribeAllCallback: () => Effect.succeed(() => {}),
} as unknown as Bus.Interface)

beforeEach(() => {
  busEvents.length = 0
})

function seedSchema() {
  Database.use((db: any) => {
    db.run(`CREATE TABLE IF NOT EXISTS "project" (
      "id" text PRIMARY KEY NOT NULL, "worktree" text NOT NULL, "vcs" text, "name" text,
      "icon_url" text, "icon_url_override" text, "icon_color" text, "time_created" integer,
      "time_updated" integer, "time_initialized" integer, "sandboxes" text NOT NULL, "commands" text)`)
    db.run(`CREATE TABLE IF NOT EXISTS "session" (
      "id" text PRIMARY KEY NOT NULL, "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
      "workspace_id" text, "parent_id" text, "context_from" text, "context_watermark" text,
      "slug" text NOT NULL, "directory" text NOT NULL, "path" text, "title" text NOT NULL,
      "version" text NOT NULL, "share_url" text, "summary_additions" integer, "summary_deletions" integer,
      "summary_files" integer, "summary_diffs" text, "metadata" text, "cost" real NOT NULL DEFAULT 0,
      "tokens_input" integer NOT NULL DEFAULT 0, "tokens_output" integer NOT NULL DEFAULT 0,
      "tokens_reasoning" integer NOT NULL DEFAULT 0, "tokens_cache_read" integer NOT NULL DEFAULT 0,
      "tokens_cache_write" integer NOT NULL DEFAULT 0, "revert" text, "permission" text, "agent" text,
      "model" text, "time_created" integer, "time_updated" integer, "time_compacting" integer,
      "time_archived" integer, "last_checkpoint_message_id" text)`)
    db.run(`CREATE TABLE IF NOT EXISTS "supervisor_registry" (
      "session_id" text NOT NULL, "supervisor_id" text NOT NULL, "mode" text NOT NULL,
      "parent_supervisor_id" text, "status" text NOT NULL, "last_outcome" text, "lifecycle" text NOT NULL,
      "agent" text NOT NULL, "description" text NOT NULL, "context_mode" text NOT NULL,
      "context_watermark" text, "background" integer NOT NULL, "tools" text, "last_turn_time" integer NOT NULL,
      "turn_count" integer DEFAULT 0 NOT NULL, "last_activity_time" integer, "last_error" text,
      "instance_id" text NOT NULL DEFAULT '', "time_completed" integer,
      "time_created" integer NOT NULL, "time_updated" integer NOT NULL,
      CONSTRAINT "supervisor_registry_pk" PRIMARY KEY("session_id","supervisor_id"))`)
    db.run(`CREATE TABLE IF NOT EXISTS "supervisor_stuck_event" (
      "id" text PRIMARY KEY NOT NULL, "session_id" text NOT NULL, "supervisor_id" text NOT NULL,
      "description" text NOT NULL, "detected_at" integer NOT NULL, "last_turn_time" integer NOT NULL,
      "stuck_duration" integer NOT NULL, "resolved_at" integer,
      "time_created" integer NOT NULL, "time_updated" integer NOT NULL)`)
    db.run(`CREATE TABLE IF NOT EXISTS "inbox" (
      "id" text PRIMARY KEY NOT NULL, "receiver_session_id" text NOT NULL REFERENCES "session"("id") ON DELETE CASCADE,
      "receiver_supervisor_id" text NOT NULL, "sender_session_id" text, "sender_supervisor_id" text,
      "type" text NOT NULL DEFAULT 'text', "content" text NOT NULL,
      "state" text DEFAULT 'queued' NOT NULL, "delivery_message_id" text, "delivered_at" integer,
      "created_at" integer NOT NULL)`)
    db.insert(ProjectTable)
      .values({ id: PROJECT, worktree: "/tmp/sv-stuck-scan-notify", vcs: "git", sandboxes: [], time_created: Date.now(), time_updated: Date.now() } as any)
      .onConflictDoNothing()
      .run()
  })
}

function seedSession(id: SessionID, parentID: SessionID | null) {
  Database.use((db: any) => {
    db.insert(SessionTable)
      .values({
        id,
        project_id: PROJECT,
        directory: "/tmp/sv-stuck-scan-notify",
        version: "1",
        slug: id,
        title: id,
        parent_id: parentID,
        time_created: Date.now(),
        time_updated: Date.now(),
      } as any)
      .onConflictDoNothing()
      .run()
  })
}

function seedSupervisor(input: {
  sessionID: SessionID
  supervisorID: string
  mode: "main" | "subagent" | "peer"
  status: "pending" | "running" | "idle"
  parentSupervisorID: string | null
  instanceID: string
  agent?: string
  lastActivityTime?: number | null
}) {
  Database.use((db: any) => {
    db.insert(SupervisorRegistryTable)
      .values({
        session_id: input.sessionID,
        supervisor_id: input.supervisorID,
        mode: input.mode,
        parent_supervisor_id: input.parentSupervisorID,
        status: input.status,
        lifecycle: input.mode === "main" ? "persistent" : "ephemeral",
        agent: input.agent ?? (input.mode === "main" ? "build" : "general"),
        description: `${input.mode} ${input.supervisorID}`,
        context_mode: "none",
        background: input.mode !== "main",
        last_turn_time: 0,
        last_activity_time: input.lastActivityTime ?? null,
        turn_count: 1,
        instance_id: input.instanceID,
        time_created: Date.now(),
        time_updated: Date.now(),
      } as any)
      .onConflictDoNothing()
      .run()
  })
}

function inboxRows(sender: SessionID) {
  return Database.use((db: any) => db.select().from(InboxTable).where(eq(InboxTable.sender_session_id, sender)).all()) as Array<{
    receiver_session_id: string
    receiver_supervisor_id: string
    sender_session_id: string
    type: string
    state: string
  }>
}

function stuckEventRows(sessionID: SessionID) {
  return Database.use((db: any) => db.select().from(SupervisorStuckEventTable).where(eq(SupervisorStuckEventTable.session_id, sessionID)).all())
}

function toastEvents() {
  return busEvents.filter((e) => e.type === TuiEvent.ToastShow.type)
}

function stuckEvents() {
  return busEvents.filter((e) => e.type === SupervisorStuck.type)
}

async function waitFor(check: () => boolean, timeoutMs = 5_000) {
  for (let waited = 0; waited < timeoutMs; waited += 100) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return check()
}

async function makeRuntime() {
  const runtime = ManagedRuntime.make(layer.pipe(Layer.provide(busLayer), Layer.provideMerge(TestClock.layer())))
  await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
  return runtime
}

async function runScan(minutes = 6) {
  const runtime = await makeRuntime()
  await runtime.runPromise(TestClock.adjust(Duration.minutes(minutes)))
  return runtime
}

describe("stuck scan notifications", () => {
  test("(a) stuck child writes one inbox row to its live parent and scopes toast to parent", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_a" as SessionID
    const CHILD = "ses_stuck_child_a" as SessionID
    seedSession(PARENT, null)
    seedSession(CHILD, PARENT)
    seedSupervisor({ sessionID: PARENT, supervisorID: "main", mode: "main", status: "idle", parentSupervisorID: null, instanceID: "stuck-live-a" })
    seedSupervisor({ sessionID: CHILD, supervisorID: "general-a", mode: "subagent", status: "running", parentSupervisorID: "main", instanceID: "stuck-live-a" })

    const runtime = await runScan()
    try {
      const ok = await waitFor(() => inboxRows(CHILD).length > 0)
      expect(ok).toBe(true)
      const rows = inboxRows(CHILD)
      expect(rows.length).toBe(1)
      expect(rows[0]!.receiver_session_id).toBe(PARENT)
      expect(rows[0]!.receiver_supervisor_id).toBe("main")
      expect(rows[0]!.type).toBe("supervisor.stuck")
      expect(rows[0]!.state).toBe("queued")
      expect(stuckEventRows(CHILD).length).toBe(1)
      const toasts = toastEvents()
      expect(toasts.length).toBe(1)
      expect((toasts[0]!.properties as { sessionID?: string }).sessionID).toBe(PARENT)
      expect(stuckEvents().length).toBe(1)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(b) dead parent receiver rejects inbox row but keeps stuck row and scoped toast", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_dead" as SessionID
    const CHILD = "ses_stuck_child_dead" as SessionID
    seedSession(PARENT, null)
    seedSession(CHILD, PARENT)
    seedSupervisor({ sessionID: CHILD, supervisorID: "general-dead", mode: "subagent", status: "running", parentSupervisorID: "main", instanceID: "stuck-live-dead" })

    const runtime = await runScan()
    try {
      expect(await waitFor(() => stuckEventRows(CHILD).length > 0)).toBe(true)
      await new Promise((r) => setTimeout(r, 300))
      expect(stuckEventRows(CHILD).length).toBe(1)
      expect(inboxRows(CHILD).length).toBe(0)
      const toasts = toastEvents()
      expect(toasts.length).toBe(1)
      expect((toasts[0]!.properties as { sessionID?: string }).sessionID).toBe(PARENT)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(c) stuck root writes no inbox row and scopes toast to itself", async () => {
    seedSchema()
    const ROOT = "ses_stuck_root_b" as SessionID
    seedSession(ROOT, null)
    seedSupervisor({ sessionID: ROOT, supervisorID: "main", mode: "main", status: "running", parentSupervisorID: null, instanceID: "stuck-live-b" })

    const runtime = await runScan()
    try {
      expect(await waitFor(() => stuckEventRows(ROOT).length > 0)).toBe(true)
      await new Promise((r) => setTimeout(r, 300))
      expect(stuckEventRows(ROOT).length).toBe(1)
      expect(inboxRows(ROOT).length).toBe(0)
      const toasts = toastEvents()
      expect(toasts.length).toBe(1)
      expect((toasts[0]!.properties as { sessionID?: string }).sessionID).toBe(ROOT)
      expect(stuckEvents().length).toBe(1)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(d) a repeated scan keeps one unresolved row and emits no duplicate notices", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_c" as SessionID
    const CHILD = "ses_stuck_child_c" as SessionID
    seedSession(PARENT, null)
    seedSession(CHILD, PARENT)
    seedSupervisor({ sessionID: PARENT, supervisorID: "main", mode: "main", status: "idle", parentSupervisorID: null, instanceID: "stuck-live-c" })
    seedSupervisor({ sessionID: CHILD, supervisorID: "general-c", mode: "subagent", status: "running", parentSupervisorID: "main", instanceID: "stuck-live-c" })

    const first = await runScan()
    try {
      expect(await waitFor(() => inboxRows(CHILD).length > 0)).toBe(true)
    } finally {
      await first.dispose()
    }

    busEvents.length = 0
    const second = await runScan()
    try {
      await new Promise((r) => setTimeout(r, 300))
      expect(inboxRows(CHILD).length).toBe(1)
      expect(stuckEventRows(CHILD).length).toBe(1)
      expect(toastEvents().length).toBe(0)
      expect(stuckEvents().length).toBe(0)
    } finally {
      await second.dispose()
    }
  }, 20_000)

  test("(e) system-spawned agents keep diagnostic rows without user notifications", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_sys" as SessionID
    const agents = ["checkpoint-writer", "dream", "distill"] as const
    const children = agents.map((agent) => ({ agent, sessionID: `ses_stuck_sys_${agent}` as SessionID, supervisorID: `subagent-${agent}` }))
    seedSession(PARENT, null)
    seedSupervisor({ sessionID: PARENT, supervisorID: "main", mode: "main", status: "idle", parentSupervisorID: null, instanceID: "stuck-live-sys" })
    for (const child of children) {
      seedSession(child.sessionID, PARENT)
      seedSupervisor({
        sessionID: child.sessionID,
        supervisorID: child.supervisorID,
        mode: "subagent",
        status: "running",
        parentSupervisorID: "main",
        instanceID: "stuck-live-sys",
        agent: child.agent,
      })
    }

    const runtime = await runScan(12)
    try {
      expect(await waitFor(() => children.every((child) => stuckEventRows(child.sessionID).length === 1))).toBe(true)
      await new Promise((r) => setTimeout(r, 300))
      for (const child of children) {
        expect(stuckEventRows(child.sessionID).length).toBe(1)
        expect(inboxRows(child.sessionID).length).toBe(0)
      }
      expect(toastEvents().length).toBe(0)
      expect(stuckEvents().length).toBe(0)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(k) touchActivity for main marks the running child supervisor row and leaves pending main untouched", async () => {
    seedSchema()
    const PARENT = "ses_activity_parent_k" as SessionID
    const CHILD = "ses_activity_child_k" as SessionID
    seedSession(PARENT, null)
    seedSession(CHILD, PARENT)
    seedSupervisor({ sessionID: CHILD, supervisorID: "main", mode: "main", status: "pending", parentSupervisorID: null, instanceID: "stuck-live-k" })
    seedSupervisor({ sessionID: CHILD, supervisorID: "general-k", mode: "subagent", status: "running", parentSupervisorID: "main", instanceID: "stuck-live-k" })
    const runtime = await makeRuntime()
    try {
      const svc = await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
      await runtime.runPromise(TestClock.adjust(Duration.seconds(10)))
      await runtime.runPromise(attachWith(svc.touchActivity(CHILD, "main"), { instance: TEST_INSTANCE }))
      const rows = Database.use(
        (db: any) => db.select().from(SupervisorRegistryTable).where(eq(SupervisorRegistryTable.session_id, CHILD)).all() as Array<{
          supervisor_id: string
          last_activity_time: number | null
        }>,
      )
      expect(rows.find((row) => row.supervisor_id === "general-k")!.last_activity_time).toBeGreaterThan(0)
      expect(rows.find((row) => row.supervisor_id === "main")!.last_activity_time).toBeNull()
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(l) touchActivity throttles against persisted last_activity_time across a fresh registry layer", async () => {
    seedSchema()
    const SESSION = "ses_activity_persisted_l" as SessionID
    seedSession(SESSION, null)
    seedSupervisor({
      sessionID: SESSION,
      supervisorID: "main",
      mode: "main",
      status: "running",
      parentSupervisorID: null,
      instanceID: "stuck-live-l",
    })
    const runtime = await makeRuntime()
    try {
      const svc = await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
      await runtime.runPromise(TestClock.adjust(Duration.seconds(10)))
      Database.use((db: any) => {
        db.update(SupervisorRegistryTable)
          .set({ last_activity_time: 5_000 })
          .where(eq(SupervisorRegistryTable.session_id, SESSION))
          .run()
        db.run(`CREATE TABLE IF NOT EXISTS "activity_write_count" ("id" integer PRIMARY KEY, "n" integer NOT NULL)`)
        db.run(`INSERT OR REPLACE INTO "activity_write_count" ("id", "n") VALUES (1, 0)`)
        db.run(`CREATE TRIGGER IF NOT EXISTS "count_activity_update" AFTER UPDATE ON "supervisor_registry" BEGIN UPDATE "activity_write_count" SET "n" = "n" + 1 WHERE "id" = 1; END`)
      })
      try {
        await runtime.runPromise(attachWith(svc.touchActivity(SESSION, "main"), { instance: TEST_INSTANCE }))
        const count = Database.use(
          (db: any) => db.all(sql`SELECT "n" FROM "activity_write_count" WHERE "id" = 1`) as Array<{ n: number }>,
        )
        expect(count[0]!.n).toBe(0)
      } finally {
        Database.use((db: any) => {
          db.run(`DROP TRIGGER IF EXISTS "count_activity_update"`)
          db.run(`DROP TABLE IF EXISTS "activity_write_count"`)
        })
      }
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(g) touchActivity throttles 100 progress writes within 1s and always writes final completion", async () => {
    seedSchema()
    const SESSION = "ses_activity_throttle_g" as SessionID
    seedSession(SESSION, null)
    seedSupervisor({
      sessionID: SESSION,
      supervisorID: "main",
      mode: "main",
      status: "running",
      parentSupervisorID: null,
      instanceID: "stuck-live-g",
    })
    const runtime = await makeRuntime()
    try {
      const svc = await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
      Database.use((db: any) => {
        db.run(`CREATE TABLE IF NOT EXISTS "activity_write_count" ("id" integer PRIMARY KEY, "n" integer NOT NULL)`)
        db.run(`INSERT OR REPLACE INTO "activity_write_count" ("id", "n") VALUES (1, 0)`)
        db.run(`CREATE TRIGGER IF NOT EXISTS "count_activity_update" AFTER UPDATE ON "supervisor_registry" BEGIN UPDATE "activity_write_count" SET "n" = "n" + 1 WHERE "id" = 1; END`)
      })
      try {
        for (let i = 0; i < 100; i++) {
          await runtime.runPromise(attachWith(svc.touchActivity(SESSION, "main"), { instance: TEST_INSTANCE }))
        }
        await runtime.runPromise(
          attachWith(svc.touchActivity(SESSION, "main", { force: true }), { instance: TEST_INSTANCE }),
        )
        const count = Database.use(
          (db: any) => db.all(sql`SELECT "n" FROM "activity_write_count" WHERE "id" = 1`) as Array<{ n: number }>,
        )
        expect(count[0]!.n).toBe(2)
      } finally {
        Database.use((db: any) => {
          db.run(`DROP TRIGGER IF EXISTS "count_activity_update"`)
          db.run(`DROP TABLE IF EXISTS "activity_write_count"`)
        })
      }
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(h) active turn beyond 5 minutes with progress every 20s is not flagged stuck", async () => {
    seedSchema()
    const SESSION = "ses_activity_active_h" as SessionID
    seedSession(SESSION, null)
    seedSupervisor({
      sessionID: SESSION,
      supervisorID: "main",
      mode: "main",
      status: "running",
      parentSupervisorID: null,
      instanceID: "stuck-live-h",
    })
    const runtime = await makeRuntime()
    try {
      const svc = await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
      for (let i = 0; i < 18; i++) {
        await runtime.runPromise(TestClock.adjust(Duration.seconds(20)))
        await runtime.runPromise(attachWith(svc.touchActivity(SESSION, "main"), { instance: TEST_INSTANCE }))
      }
      await new Promise((r) => setTimeout(r, 200))
      expect(stuckEventRows(SESSION).length).toBe(0)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(i) idle turn beyond 5 minutes is still flagged stuck", async () => {
    seedSchema()
    const SESSION = "ses_activity_idle_i" as SessionID
    seedSession(SESSION, null)
    seedSupervisor({
      sessionID: SESSION,
      supervisorID: "main",
      mode: "main",
      status: "running",
      parentSupervisorID: null,
      instanceID: "stuck-live-i",
    })
    const runtime = await runScan()
    try {
      expect(await waitFor(() => stuckEventRows(SESSION).length === 1)).toBe(true)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)

  test("(j) checkpoint-writer is not flagged during its 10 minute timeout window", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_writer" as SessionID
    const CHILD = "ses_stuck_child_writer" as SessionID
    const NORMAL = "ses_stuck_child_normal_writer" as SessionID
    seedSession(PARENT, null)
    seedSession(CHILD, PARENT)
    seedSession(NORMAL, PARENT)
    seedSupervisor({ sessionID: PARENT, supervisorID: "main", mode: "main", status: "idle", parentSupervisorID: null, instanceID: "stuck-live-writer" })
    seedSupervisor({
      sessionID: CHILD,
      supervisorID: "subagent-checkpoint-writer",
      mode: "subagent",
      status: "running",
      parentSupervisorID: "main",
      instanceID: "stuck-live-writer",
      agent: "checkpoint-writer",
    })
    seedSupervisor({
      sessionID: NORMAL,
      supervisorID: "general-normal-writer",
      mode: "subagent",
      status: "running",
      parentSupervisorID: "main",
      instanceID: "stuck-live-writer",
    })

    const early = await runScan(6)
    try {
      expect(await waitFor(() => stuckEventRows(NORMAL).length === 1)).toBe(true)
      expect(stuckEventRows(CHILD).length).toBe(0)
    } finally {
      await early.dispose()
    }

    const late = await runScan(12)
    try {
      expect(await waitFor(() => stuckEventRows(CHILD).length === 1)).toBe(true)
    } finally {
      await late.dispose()
    }
  }, 20_000)

  test("(f) active running child with fresh activity is not flagged while idle sibling is", async () => {
    seedSchema()
    const PARENT = "ses_stuck_parent_f" as SessionID
    const ACTIVE = "ses_stuck_child_active_f" as SessionID
    const IDLE = "ses_stuck_child_idle_f" as SessionID
    seedSession(PARENT, null)
    seedSession(ACTIVE, PARENT)
    seedSession(IDLE, PARENT)
    seedSupervisor({
      sessionID: PARENT,
      supervisorID: "main",
      mode: "main",
      status: "idle",
      parentSupervisorID: null,
      instanceID: "stuck-live-f",
    })
    seedSupervisor({
      sessionID: ACTIVE,
      supervisorID: "general-active",
      mode: "subagent",
      status: "running",
      parentSupervisorID: "main",
      instanceID: "stuck-live-f",
    })
    seedSupervisor({
      sessionID: IDLE,
      supervisorID: "general-idle",
      mode: "subagent",
      status: "running",
      parentSupervisorID: "main",
      instanceID: "stuck-live-f",
    })
    Database.use((db: any) => {
      db.update(SupervisorRegistryTable)
        .set({ last_activity_time: 300_000 })
        .where(eq(SupervisorRegistryTable.session_id, ACTIVE))
        .run()
    })
    const runtime = await runScan()
    try {
      expect(await waitFor(() => stuckEventRows(IDLE).length === 1)).toBe(true)
      expect(stuckEventRows(ACTIVE).length).toBe(0)
      expect(inboxRows(ACTIVE).length).toBe(0)
    } finally {
      await runtime.dispose()
    }
  }, 20_000)
})
