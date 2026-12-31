// A subagent row stayed `pending` with no first turn when its first status write ran
// while another connection's write transaction was open. The status write
// is a synchronous legacy write: it blocked the JS thread in SQLite's busy handler,
// so the open transaction could not finish, the write threw SQLITE_BUSY, and the
// defect skipped the turn. Here a second connection holds the write lock and marks
// the writer gate active (as an Effect-client transaction does); it releases from a
// timer, which can only fire if the JS thread is not blocked.
import { testDbPath } from "./preload"
import { describe, expect, test, afterAll, beforeAll } from "bun:test"
import { Database as Native } from "bun:sqlite"
import { Effect, Layer, ManagedRuntime } from "effect"
import { Service, layer } from "../src/registry"
import { SupervisorTurn } from "../src/turn"
import { enqueueInboxRow } from "@opencode-ai/inbox/enqueue"
import { linkSupervisorTask, listLinksBySession } from "../src/task-link"
import { Bus } from "@opencode-ai/bus"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { enter, exit } from "@opencode-ai/core/database/writer-gate"
import { attachWith } from "@opencode-ai/core/effect/run-service"
import type { InstanceContext } from "@opencode-ai/project/instance"
import type { SessionID } from "@opencode-ai/core/session/schema"

const runtime = ManagedRuntime.make(layer.pipe(Layer.provide(Bus.layer)))
const TEST_INSTANCE: InstanceContext = {
  directory: "/tmp/sv-test",
  worktree: "/tmp/sv-test",
  project: { id: "proj_test" as never, worktree: "/tmp/sv-test", time: { created: 1, updated: 1 }, sandboxes: [] },
}
const run = <A, E>(effect: Effect.Effect<A, E, Service>) =>
  runtime.runPromise(attachWith(effect, { instance: TEST_INSTANCE }))
const svc = await runtime.runPromise(attachWith(Service, { instance: TEST_INSTANCE }))
const sessionID = "ses_test_turn_gate" as SessionID

afterAll(async () => {
  await runtime.dispose()
  Database.close()
})

// supervisor_registry.session_id FK-references SessionTable.id (onDelete cascade) and
// SessionTable.project_id FK-references ProjectTable.id (notNull). The supervisor layer
// bootstraps only the supervisor_* tables, so seed the minimal project+session schema
// Before any register() runs, initialize inline (similar to stuck-event.test.ts).
const PROJECT_ID = "proj_test_turn_gate"

beforeAll(() => {
  Database.use((db: any) => {
    db.run(`CREATE TABLE IF NOT EXISTS "project" (
      "id" text PRIMARY KEY NOT NULL,
      "worktree" text NOT NULL,
      "vcs" text,
      "name" text,
      "icon_url" text,
      "icon_url_override" text,
      "icon_color" text,
      "time_created" integer,
      "time_updated" integer,
      "time_initialized" integer,
      "sandboxes" text NOT NULL,
      "commands" text
    )`)
    db.run(`CREATE TABLE IF NOT EXISTS "session" (
      "id" text PRIMARY KEY NOT NULL,
      "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
      "workspace_id" text,
      "parent_id" text,
      "context_from" text,
      "context_watermark" text,
      "slug" text NOT NULL,
      "directory" text NOT NULL,
      "path" text,
      "title" text NOT NULL,
      "version" text NOT NULL,
      "share_url" text,
      "summary_additions" integer,
      "summary_deletions" integer,
      "summary_files" integer,
      "summary_diffs" text,
      "metadata" text,
      "cost" real NOT NULL DEFAULT 0,
      "tokens_input" integer NOT NULL DEFAULT 0,
      "tokens_output" integer NOT NULL DEFAULT 0,
      "tokens_reasoning" integer NOT NULL DEFAULT 0,
      "tokens_cache_read" integer NOT NULL DEFAULT 0,
      "tokens_cache_write" integer NOT NULL DEFAULT 0,
      "revert" text,
      "permission" text,
      "agent" text,
      "model" text,
      "time_created" integer,
      "time_updated" integer,
      "time_compacting" integer,
      "time_archived" integer,
      "last_checkpoint_message_id" text
    )`)
    db.insert(ProjectTable)
      .values({
        id: PROJECT_ID,
        worktree: "/tmp",
        vcs: "git",
        sandboxes: [],
        time_created: Date.now(),
        time_updated: Date.now(),
      } as any)
      .onConflictDoNothing()
      .run()
    for (const sid of [sessionID]) {
      db.insert(SessionTable)
        .values({
          id: sid as any,
          project_id: PROJECT_ID as any,
          slug: `slug-${sid}`,
          directory: "/tmp",
          title: "registry test session",
          version: "1",
          time_created: Date.now(),
          time_updated: Date.now(),
        } as any)
        .onConflictDoNothing()
        .run()
    }
  })
})


// Hold the write lock on a second connection with the gate marked active, as an open
// Effect-client transaction does, and release it after `ms` from a timer.
function holdWriteLock(ms: number) {
  const holder = new Native(testDbPath)
  holder.run("PRAGMA busy_timeout = 5000")
  holder.run("BEGIN IMMEDIATE")
  enter()
  let released = false
  const release = () => {
    if (released) return
    released = true
    holder.run("COMMIT")
    holder.close()
    exit()
  }
  setTimeout(release, ms)
  return release
}

describe("first turn under a concurrent write transaction", () => {
  test("the turn runs and settles instead of staying pending", async () => {
    await run(
      svc.register({
        sessionID,
        supervisorID: "general-4",
        mode: "subagent",
        agent: "general",
        description: "level 4",
        contextMode: "none",
        background: true,
        lifecycle: "ephemeral",
      }),
    )
    const release = holdWriteLock(300)
    let ran = false
    const started = performance.now()
    try {
      const exitValue = await run(
        SupervisorTurn.runTurn(sessionID, "general-4", Effect.sync(() => (ran = true))).pipe(Effect.exit),
      )
      const elapsed = performance.now() - started
      expect(exitValue._tag).toBe("Success")
      expect(ran).toBe(true)
      // The holder released from its timer, so the thread was never blocked in SQLite.
      expect(elapsed).toBeLessThan(3_000)
    } finally {
      release()
    }
    const row = await run(svc.get(sessionID, "general-4"))
    expect(row?.status).toBe("idle")
    expect(row?.lastOutcome).toBe("success")
  }, 20_000)

  test("a status write that fails still runs the turn and settles the row", async () => {
    await run(
      svc.register({
        sessionID,
        supervisorID: "general-5",
        mode: "subagent",
        agent: "general",
        description: "level 5",
        contextMode: "none",
        background: true,
        lifecycle: "ephemeral",
      }),
    )
    let calls = 0
    const failing = {
      ...svc,
      updateStatus: (...args: Parameters<typeof svc.updateStatus>) => {
        calls++
        if (calls === 1) return Effect.die(new Error("SQLITE_BUSY: database is locked"))
        return svc.updateStatus(...args)
      },
    }
    let ran = false
    const exitValue = await runtime.runPromise(
      attachWith(
        SupervisorTurn.runTurn(sessionID, "general-5", Effect.sync(() => (ran = true))).pipe(
          Effect.provideService(Service, failing as typeof svc),
          Effect.exit,
        ),
        { instance: TEST_INSTANCE },
      ),
    )
    expect(exitValue._tag).toBe("Success")
    expect(ran).toBe(true)
    const row = await run(svc.get(sessionID, "general-5"))
    expect(row?.status).toBe("idle")
    expect(row?.lastOutcome).toBe("success")
  }, 20_000)

  test("an inbox notice enqueued under the open transaction waits for it", async () => {
    Database.use((db: any) =>
      db.run(`CREATE TABLE IF NOT EXISTS "inbox" (
        "id" text PRIMARY KEY, "receiver_session_id" text NOT NULL, "receiver_supervisor_id" text NOT NULL,
        "sender_session_id" text, "sender_supervisor_id" text, "type" text DEFAULT 'text' NOT NULL,
        "content" text NOT NULL, "state" text DEFAULT 'queued' NOT NULL, "delivery_message_id" text,
        "delivered_at" integer, "created_at" integer NOT NULL)`),
    )
    const release = holdWriteLock(300)
    const started = performance.now()
    try {
      const exitValue = await Effect.runPromise(
        enqueueInboxRow(() => Effect.succeed({ supervisorID: "main" } as never), {
          receiverSessionID: sessionID,
          receiverSupervisorID: "main",
          senderSessionID: sessionID,
          senderSupervisorID: "general-4",
          type: "supervisor_notification",
          content: "level 4 completed",
        }).pipe(Effect.exit),
      )
      expect(exitValue._tag).toBe("Success")
      expect(performance.now() - started).toBeLessThan(3_000)
    } finally {
      release()
    }
  }, 20_000)
})

// Per-step bookkeeping writes (turn counter, activity heartbeat, agent rename, task link)
// are synchronous legacy writes too; each runs under the same holder.
describe("registry bookkeeping writes under a concurrent write transaction", () => {
  const cases: Array<[string, () => Effect.Effect<unknown, unknown, never>]> = [
    ["updateTurn", () => svc.updateTurn(sessionID, "general-6")],
    ["touchActivity", () => svc.touchActivity(sessionID, "general-6", { force: true })],
    ["updateAgent", () => svc.updateAgent(sessionID, "general-6", "explore")],
    ["linkSupervisorTask", () => linkSupervisorTask("general-6", sessionID, "t1", "assignee")],
  ]
  beforeAll(async () => {
    await run(
      svc.register({
        sessionID,
        supervisorID: "general-6",
        mode: "subagent",
        agent: "general",
        description: "bookkeeping",
        contextMode: "none",
        background: true,
        lifecycle: "ephemeral",
      }),
    )
    await run(svc.updateStatus(sessionID, "general-6", { status: "running" }))
  })
  for (const [name, write] of cases) {
    test(`${name} waits for the transaction instead of blocking`, async () => {
      const release = holdWriteLock(300)
      const started = performance.now()
      try {
        const exitValue = await run(write().pipe(Effect.exit) as never)
        expect((exitValue as { _tag: string })._tag).toBe("Success")
        expect(performance.now() - started).toBeLessThan(3_000)
      } finally {
        release()
      }
    }, 20_000)
  }
  test("the writes landed", async () => {
    const row = await run(svc.get(sessionID, "general-6"))
    expect(row?.turnCount).toBe(1)
    expect(row?.agent).toBe("explore")
    const links = await Effect.runPromise(listLinksBySession(sessionID))
    expect(links.map((l) => l.task_id)).toEqual(["t1"])
  })
})
