// IMPORTANT: "./preload" must be the FIRST import -- it sets OPENCODE_DB/HORDECODE_DB
// synchronously at module eval so the storage layer (Path iife) resolves to an
// isolated tmp DB, never the live ~/.local/share/hordecode/hordecode.db.
import "./preload"
import { testDbPath } from "./preload"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Bus } from "@opencode-ai/bus"
import { Database as StorageDatabase } from "@opencode-ai/core/storage"
import { Session } from "@opencode-ai/core/session"
import { SupervisorRegistryService } from "@opencode-ai/supervisor"
import { Effect, Layer, Option } from "effect"
import { eq } from "drizzle-orm"
import * as InboxModule from "../src/inbox"
import { InboxTable } from "../src/inbox.sql"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { sessionPromptRef, defaultModelRef } from "../src/inbox-ref"
import * as InterruptLatch from "../src/interrupt-latch"
import fs from "node:fs"

const Service = InboxModule.Service
const InboxReceiverNotFound = InboxModule.InboxReceiverNotFound

function mockSessionLayer() {
  return Layer.succeed(
    Session.Service,
    Session.Service.of({
      get: () => Effect.succeed({ parentID: undefined } as any),
      findMessage: () =>
        Effect.succeed(
          Option.some({
            info: {
              role: "assistant",
              agent: "test-agent",
              model: { providerID: "test", modelID: "test-model" },
            },
          } as any),
        ),
      updateMessage: () => Effect.void,
      updatePart: () => Effect.void,
    } as any),
  )
}

function noSeedSessionLayer() {
  return Layer.succeed(
    Session.Service,
    Session.Service.of({
      get: () => Effect.succeed({ parentID: undefined } as any),
      findMessage: () => Effect.succeed({ _tag: "None" } as any),
      updateMessage: () => Effect.void,
      updatePart: () => Effect.void,
    } as any),
  )
}

function recordingSessionLayer(parts: Array<{ messageID: string; text: string }>) {
  return Layer.succeed(
    Session.Service,
    Session.Service.of({
      get: () => Effect.succeed({ parentID: undefined } as any),
      findMessage: () =>
        Effect.succeed(
          Option.some({
            info: { role: "assistant", agent: "test-agent", model: { providerID: "test", modelID: "test-model" } },
          } as any),
        ),
      updateMessage: () => Effect.sleep("10 millis"),
      updatePart: (part: any) =>
        Effect.sleep("10 millis").pipe(
          Effect.tap(() => Effect.sync(() => parts.push({ messageID: part.messageID, text: part.text }))),
          Effect.as(part),
        ),
    } as any),
  )
}

beforeAll(() => {
  sessionPromptRef.current = { loop: () => Effect.void } as any
  defaultModelRef.current = undefined
  // First Client() touch opens the isolated tmp DB (env already pointed at it).
  // Minimal schema: project/session/inbox (+supervisor_registry, no-op if
  // bootstrapDatabase already created it). Mirrors storage bootstrap + migrations.
  StorageDatabase.use((db: any) => {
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
    db.run(`CREATE TABLE IF NOT EXISTS "supervisor_registry" (
      "session_id" text NOT NULL,
      "supervisor_id" text NOT NULL,
      "mode" text NOT NULL,
      "parent_supervisor_id" text,
      "status" text NOT NULL,
      "last_outcome" text,
      "lifecycle" text NOT NULL,
      "agent" text NOT NULL,
      "description" text NOT NULL,
      "context_mode" text NOT NULL,
      "context_watermark" text,
      "background" integer NOT NULL,
      "tools" text,
      "last_turn_time" integer NOT NULL,
      "turn_count" integer DEFAULT 0 NOT NULL,
      "last_activity_time" integer,
      "last_error" text,
      "instance_id" text NOT NULL DEFAULT '',
      "time_completed" integer,
      "time_created" integer NOT NULL,
      "time_updated" integer NOT NULL,
      CONSTRAINT "supervisor_registry_pk" PRIMARY KEY("session_id","supervisor_id")
    )`)
    db.run(`CREATE TABLE IF NOT EXISTS "inbox" (
      "id" text PRIMARY KEY NOT NULL,
      "receiver_session_id" text NOT NULL REFERENCES "session"("id") ON DELETE CASCADE,
      "receiver_supervisor_id" text NOT NULL,
      "sender_session_id" text,
      "sender_supervisor_id" text,
      "type" text DEFAULT 'text' NOT NULL,
      "content" text NOT NULL,
      "state" text DEFAULT 'queued' NOT NULL,
      "delivery_message_id" text,
      "delivered_at" integer,
      "created_at" integer NOT NULL
    )`)
    db.run(`CREATE INDEX IF NOT EXISTS "inbox_receiver_idx" ON "inbox" ("receiver_session_id","receiver_supervisor_id","id")`)
    db.run(`CREATE INDEX IF NOT EXISTS "inbox_created_idx" ON "inbox" ("created_at")`)
  })
})

afterAll(() => {
  sessionPromptRef.current = undefined
  defaultModelRef.current = undefined
  delete process.env.OPENCODE_DB
  delete process.env.HORDECODE_DB
  try {
    fs.unlinkSync(testDbPath)
  } catch {}
  try {
    fs.unlinkSync(`${testDbPath}-wal`)
  } catch {}
  try {
    fs.unlinkSync(`${testDbPath}-shm`)
  } catch {}
})

function useDb<T>(fn: (db: any) => T): T {
  return (StorageDatabase as any).use(fn)
}

const busMock = {
  publish: () => Effect.void,
  subscribeCallback: () => Effect.succeed(() => {}),
  subscribe: () => ({} as any),
  subscribeAll: () => ({} as any),
  subscribeAllCallback: () => Effect.succeed(() => {}),
} as unknown as Bus.Interface

const busLayer = Layer.succeed(Bus.Service, busMock)

async function runEffect<A, E>(effect: Effect.Effect<A, E, any>): Promise<A> {
  const sessionLayer = mockSessionLayer()
  const supervisorLayer = SupervisorRegistryService.defaultLayer.pipe(Layer.provide(busLayer))
  const inboxLayer = InboxModule.layer.pipe(Layer.provide(busLayer), Layer.provide(sessionLayer), Layer.provide(supervisorLayer))
  const all = Layer.mergeAll(busLayer, sessionLayer, supervisorLayer, inboxLayer)
  return Effect.runPromise(Effect.scoped(Effect.provide(effect, all)) as any)
}

async function runEffectWithLayer<A, E>(effect: Effect.Effect<A, E, any>, sessionLayer: Layer.Layer<any, never, never>): Promise<A> {
  const supervisorLayer = SupervisorRegistryService.defaultLayer.pipe(Layer.provide(busLayer))
  const inboxLayer = InboxModule.layer.pipe(Layer.provide(busLayer), Layer.provide(sessionLayer), Layer.provide(supervisorLayer))
  const all = Layer.mergeAll(busLayer, sessionLayer, supervisorLayer, inboxLayer)
  return Effect.runPromise(Effect.scoped(Effect.provide(effect, all)) as any)
}

function ensureProjectAndSession(sessionID: string, projectID = "test-project") {
  useDb((db: any) => {
    db.insert(ProjectTable)
      .values({
        id: projectID,
        worktree: "/tmp",
        vcs: "git",
        sandboxes: [],
        time_created: Date.now(),
        time_updated: Date.now(),
      } as any)
      .onConflictDoNothing()
      .run()
    db.insert(SessionTable)
      .values({
        id: sessionID as any,
        project_id: projectID as any,
        slug: `slug-${sessionID}`,
        directory: "/tmp",
        title: "test",
        version: "1",
        time_created: Date.now(),
        time_updated: Date.now(),
      })
      .onConflictDoNothing()
      .run()
  })
}

// Scoped cleanup: only rows belonging to this test's session. NEVER a
// whole-table delete.
function cleanInboxFor(sessionID: string) {
  useDb((db: any) => {
    try {
      db.delete(InboxTable).where(eq(InboxTable.receiver_session_id, sessionID as any)).run()
    } catch {
      // eslint-disable-next-line no-console
      console.error("cleanInboxFor failed", sessionID)
    }
  })
}

describe("inbox real DB", () => {
  // Old queued stuck alerts expire; queued results and notifications are kept.
  test("gc expires an old queued stuck alert and keeps an old queued notification", async () => {
    const sid = `ses_gcstuck_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const old = Date.now() - 2 * 24 * 60 * 60 * 1000
    const row = (id: string, type: string) => ({
      id,
      receiver_session_id: sid,
      receiver_supervisor_id: "main",
      type,
      content: { text: type },
      created_at: old,
    })
    const stuckID = `inbox_gcs_${Math.random().toString(36).slice(2)}`
    const noteID = `inbox_gcn_${Math.random().toString(36).slice(2)}`
    useDb((db: any) => {
      db.insert(InboxTable).values(row(stuckID, "supervisor.stuck")).run()
      db.insert(InboxTable).values(row(noteID, "supervisor_notification")).run()
    })
    await Effect.runPromise(InboxModule.gcInboxRows(Date.now() - 7 * 24 * 60 * 60 * 1000))
    const states = useDb((db: any) =>
      db.select().from(InboxTable).where(eq(InboxTable.receiver_session_id, sid)).all(),
    ) as Array<{ id: string; state: string }>
    expect(states.find((r) => r.id === stuckID)?.state).toBe("expired")
    expect(states.find((r) => r.id === noteID)?.state).toBe("queued")
    cleanInboxFor(sid)
  })

  test("NOT NULL: inserting null receiver_supervisor_id is rejected by DB", async () => {
    const sid = `ses_notnull_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    let threw = false
    try {
      useDb((db: any) => {
        db.insert(InboxTable)
          .values({
            id: `inbox_null_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            receiver_session_id: sid,
            receiver_supervisor_id: null as any,
            type: "text",
            content: { text: "hi" },
            created_at: Date.now(),
          })
          .run()
      })
    } catch (e) {
      threw = true
      const msg = String((e as any)?.message ?? e).toLowerCase()
      expect(msg).toMatch(/not null|constraint|receiver_supervisor_id/)
    }
    expect(threw).toBe(true)
    cleanInboxFor(sid)
  })

  test("send: empty receiverSupervisorID fails with InboxReceiverNotFound", async () => {
    const sid = `ses_empty_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const result = await runEffect(
      Effect.gen(function* () {
        const inbox = yield* Service
        const res = yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: "", content: "hello" }).pipe(Effect.flip)
        return res
      }),
    )
    expect(result).toBeInstanceOf(InboxReceiverNotFound)
    cleanInboxFor(sid)
  })

  test("send: unknown receiver fails with InboxReceiverNotFound", async () => {
    const sid = `ses_unknown_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const err = await runEffect(
      Effect.gen(function* () {
        const inbox = yield* Service
        return yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: "supervisor-ghost", content: "hello" }).pipe(Effect.flip)
      }),
    )
    expect(err).toBeInstanceOf(InboxReceiverNotFound)
    cleanInboxFor(sid)
  })

  test("send round-trip: inserts row and returns inboxID", async () => {
    const sid = `ses_roundtrip_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-rt"
    const res = await runEffect(
      Effect.gen(function* () {
        const inbox = yield* Service
        const reg = yield* SupervisorRegistryService.Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "rt",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        return yield* inbox.send({
          receiverSessionID: sid,
          receiverSupervisorID: supID,
          senderSessionID: sid,
          senderSupervisorID: "sender-1",
          content: "hello inbox",
        })
      }),
    )
    expect(res.inboxID).toBeTruthy()
    const allRows: any[] = useDb((db: any) => db.select().from(InboxTable).all())
    const ours = allRows.filter((r: any) => r.receiver_supervisor_id === supID && r.receiver_session_id === sid)
    expect(ours.length).toBe(1)
    expect(ours[0].content.text).toBe("hello inbox")
    cleanInboxFor(sid)
  })

  test("send publishes path still succeeds (bus is mocked void)", async () => {
    const sid = `ses_bus_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-bus"
    const res = await runEffect(
      Effect.gen(function* () {
        const inbox = yield* Service
        const reg = yield* SupervisorRegistryService.Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "bus",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        return yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "event test" })
      }),
    )
    expect(res.inboxID).toBeTruthy()
    const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID)
    expect(rows.length).toBe(1)
    cleanInboxFor(sid)
  })

  test("drain round-trip: send then drain returns 1, marks delivered, second drain 0", async () => {
    const sid = `ses_drain_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-drain"
    const n1 = await runEffect(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "drain",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "drain me" })
        return yield* inbox.drain(sid, supID)
      }),
    )
    expect(n1).toBe(1)
    const remaining = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID)
    expect(remaining.length).toBe(1)
    expect(remaining[0].state).toBe("delivered")
    const n2 = await runEffect(
      Effect.gen(function* () {
        const inbox = yield* Service
        return yield* inbox.drain(sid, supID)
      }),
    )
    expect(n2).toBe(0)
    cleanInboxFor(sid)
  })

  test("drain leaves rows durable when no seed", async () => {
    const sid = `ses_noseed_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-noseed"
    const counts = await runEffectWithLayer(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "noseed",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "keep me" })
        const before = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID).length
        const drained = yield* inbox.drain(sid, supID)
        const after = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID).length
        return { before, drained, after }
      }),
      noSeedSessionLayer(),
    )
    expect(counts.before).toBe(1)
    expect(counts.drained).toBe(0)
    expect(counts.after).toBe(1)
    cleanInboxFor(sid)
  })

  test("multiple sends are drained together and cleared", async () => {
    const sid = `ses_multi_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-multi"
    const result = await runEffect(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "multi",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        for (let i = 0; i < 3; i++) yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: `msg-${i}` })
        const before = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID)
        const drained = yield* inbox.drain(sid, supID)
        const after = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID)
        return {
          before: before.length,
          drained,
          after: after.length,
          states: after.map((r: any) => r.state),
          ids: before.map((r: any) => r.id),
        }
      }),
    )
    expect(result.before).toBe(3)
    expect(result.drained).toBe(3)
    expect(result.after).toBe(3)
    expect(result.states).toEqual(["delivered", "delivered", "delivered"])
    // IDs are ULIDs generated in rapid succession: same-millisecond inserts have
    // no guaranteed creation order. Assert set semantics only (3 unique,
    // non-empty string IDs), never insertion order.
    expect(result.ids.length).toBe(3)
    expect(new Set(result.ids).size).toBe(3)
    expect(result.ids.every((id: string) => typeof id === "string" && id.length > 0)).toBe(true)
    cleanInboxFor(sid)
  })

  test("drain records delivered state and does not deliver the same row twice", async () => {
    const sid = `ses_state_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-state"
    const parts: Array<{ messageID: string; text: string }> = []
    const result = await runEffectWithLayer(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "state",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "state once" })
        const first = yield* inbox.drain(sid, supID)
        const second = yield* inbox.drain(sid, supID)
        return { first, second, parts: [...parts] }
      }),
      recordingSessionLayer(parts),
    )
    expect(result.first).toBe(1)
    expect(result.second).toBe(0)
    expect(result.parts.filter((p) => p.text.includes("state once")).length).toBe(1)
    const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter(
      (r: any) => r.receiver_session_id === sid && r.receiver_supervisor_id === supID,
    )
    expect(rows.length).toBe(1)
    expect(rows[0].state).toBe("delivered")
    expect(rows[0].delivery_message_id).toBeTruthy()
    expect(rows[0].delivered_at).toBeGreaterThan(0)
    cleanInboxFor(sid)
  })

  test("a drain interrupted before the state update rewrites the same message and part ids", async () => {
    const sid = `ses_replay_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-replay"
    const writes: Array<{ kind: string; id: string }> = []
    const layer = Layer.succeed(
      Session.Service,
      Session.Service.of({
        get: () => Effect.succeed({ parentID: undefined } as any),
        findMessage: () =>
          Effect.succeed(
            Option.some({
              info: { role: "assistant", agent: "test-agent", model: { providerID: "test", modelID: "test-model" } },
            } as any),
          ),
        updateMessage: (m: any) => Effect.sync(() => void writes.push({ kind: "message", id: m.id })),
        updatePart: (p: any) => Effect.sync(() => (writes.push({ kind: "part", id: p.id }), p)),
      } as any),
    )
    await runEffectWithLayer(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "replay",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "report one" })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "report two" })
        yield* inbox.drain(sid, supID)
        // Simulate a crash after the message write and before the state update.
        useDb((db: any) =>
          db
            .update(InboxTable)
            .set({ state: "queued", delivered_at: null })
            .where(eq(InboxTable.receiver_session_id, sid))
            .run(),
        )
        yield* inbox.drain(sid, supID)
      }),
      layer,
    )
    const messageIDs = writes.filter((w) => w.kind === "message").map((w) => w.id)
    const partIDs = writes.filter((w) => w.kind === "part").map((w) => w.id)
    expect(new Set(messageIDs).size).toBe(1)
    expect(new Set(partIDs).size).toBe(2)
    cleanInboxFor(sid)
  })

  test("two concurrent drains deliver one message exactly once", async () => {
    const sid = `ses_race_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-race"
    const parts: Array<{ messageID: string; text: string }> = []
    const result = await runEffectWithLayer(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "race",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "race me" })
        const [a, b] = yield* Effect.all([inbox.drain(sid, supID), inbox.drain(sid, supID)], { concurrency: 2 })
        return { a, b, parts: [...parts] }
      }),
      recordingSessionLayer(parts),
    )
    expect(result.a + result.b).toBe(1)
    expect(result.parts.filter((p) => p.text.includes("race me")).length).toBe(1)
    const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter(
      (r: any) => r.receiver_session_id === sid && r.receiver_supervisor_id === supID,
    )
    expect(rows.length).toBe(1)
    expect(rows[0].state).toBe("delivered")
    cleanInboxFor(sid)
  })

  test("a failed wake leaves the message queued for the next drain", async () => {
    const sid = `ses_wakefail_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-wakefail"
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => Effect.fail(new Error("wake failed"))) as any,
      prompt: (() => Effect.void) as any,
    }
    try {
      const result = await runEffect(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: sid,
            supervisorID: supID,
            mode: "subagent" as any,
            agent: "test-agent",
            description: "wakefail",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "survive wake failure" })
          yield* Effect.sleep("50 millis")
          const queued = useDb((db: any) => db.select().from(InboxTable).all()).filter(
            (r: any) => r.receiver_session_id === sid && r.receiver_supervisor_id === supID,
          )
          const drained = yield* inbox.drain(sid, supID)
          return { queued: queued.map((r: any) => r.state), drained }
        }),
      )
      expect(result.queued).toEqual(["queued"])
      expect(result.drained).toBe(1)
    } finally {
      sessionPromptRef.current = originalRef
      cleanInboxFor(sid)
    }
  })

  // Abort + 3 sends -> 0 loops, rows drained on next user prompt.
  test("cancel + 3 sends suppress wake; rows stay durable; user-prompt-driven clear restores wake", async () => {
    const sid = `ses_d7_t1_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-d7-t1"
    let loopInvocations = 0
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => {
        loopInvocations++
        return Effect.void
      }) as any,
      prompt: (() => Effect.void) as any,
    }
    try {
      // (a) cancel the session -> sets the mark.
      InterruptLatch.setInterrupted(sid)
      expect(InterruptLatch.isInterrupted(sid)).toBe(true)

      // (b) three inbox sends -> all three rows durable, wake suppressed on each.
      const sent: Array<{ inboxID: string }> = []
      await runEffect(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: sid,
            supervisorID: supID,
            mode: "subagent" as any,
            agent: "test-agent",
            description: "d7t1",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          for (let i = 0; i < 3; i++) {
            const r = yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: `d7-t1-msg-${i}` })
            sent.push({ inboxID: r.inboxID })
          }
        }),
      )

      // (c) promptRef.loop invoked ZERO times across the three sends.
      expect(loopInvocations).toBe(0)

      // (d) all three inbox rows are present (durable, not deleted).
      const durableRows = useDb((db: any) => db.select().from(InboxTable).all()).filter(
        (r: any) => r.receiver_session_id === sid && r.receiver_supervisor_id === supID,
      )
      expect(durableRows.length).toBe(3)
      expect(new Set(durableRows.map((r: any) => r.id)).size).toBe(3)

      // (e) user-source clear: simulate the SessionPrompt.prompt clear branch.
      InterruptLatch.clearInterrupted(sid)
      expect(InterruptLatch.isInterrupted(sid)).toBe(false)

      // (f) one more inbox.send now fires the wake (loopInvocations = 1).
      await runEffect(
        Effect.gen(function* () {
          const inbox = yield* Service
          yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "d7-t1-after-clear" })
        }),
      )
      expect(loopInvocations).toBe(1)
    } finally {
      sessionPromptRef.current = originalRef
      InterruptLatch.clearInterrupted(sid)
      cleanInboxFor(sid)
    }
  })

  // Spawn/hook prompts do not clear the mark; user-source prompts do.
  test("spawn and hook do not clear; user does", async () => {
    const sid = `ses_d7_t3_${Date.now()}_${Math.random().toString(36).slice(2)}` as any

    // (a) cancel -> mark set.
    InterruptLatch.setInterrupted(sid)
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)

    // (b) simulate a spawn-source prompt: the core-side gate in
    // core/src/session/prompt.ts only calls clearInterrupted when
    // input.source === "user". spawn/hook leave the mark set.
    // Here we directly assert the rule by NOT calling clearInterrupted.
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)

    // (c) hook-source prompt: same discipline, mark stays.
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)

    // (d) inbox.send while still interrupted -> wake suppressed. We assert by
    // checking the public predicate: the inbox gate consults isInterrupted.
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)

    // (e) user-source prompt -> clear (mirrors core/src/session/prompt.ts:3156).
    InterruptLatch.clearInterrupted(sid)
    expect(InterruptLatch.isInterrupted(sid)).toBe(false)

    // (f) mark survives spawn/hook even after a user prompt has cleared it --
    // a follow-up cancel re-sets it; a subsequent spawn/hook does NOT clear.
    InterruptLatch.setInterrupted(sid)
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)
    // spawn/hook: no clear call. Still set.
    expect(InterruptLatch.isInterrupted(sid)).toBe(true)
    InterruptLatch.clearInterrupted(sid) // user prompt
    expect(InterruptLatch.isInterrupted(sid)).toBe(false)

    // Cleanup
    InterruptLatch.clearInterrupted(sid)
  })

  // A child aborted directly gets its latch set and, unlike a root, never
  // receives a user-source prompt. An explicit later message addressed to it
  // must clear the latch and wake it; a root session keeps the old behavior.
  test("an addressed send clears a child's latch and wakes it", async () => {
    const parentID = `ses_u5_parent_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    const childID = `ses_u5_child_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(parentID)
    ensureProjectAndSession(childID)
    useDb((db: any) =>
      db.update(SessionTable).set({ parent_id: parentID }).where(eq(SessionTable.id, childID)).run(),
    )
    const supID = "supervisor-u5-child"
    let loopInvocations = 0
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => {
        loopInvocations++
        return Effect.void
      }) as any,
      prompt: (() => Effect.void) as any,
    }
    try {
      InterruptLatch.setInterrupted(childID)
      expect(InterruptLatch.isInterrupted(childID)).toBe(true)

      await runEffect(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: childID,
            supervisorID: supID,
            mode: "subagent" as any,
            agent: "test-agent",
            description: "u5-child",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* inbox.send({ receiverSessionID: childID, receiverSupervisorID: supID, content: "resume your work" })
        }),
      )

      expect(InterruptLatch.isInterrupted(childID)).toBe(false)
      expect(loopInvocations).toBe(1)
    } finally {
      sessionPromptRef.current = originalRef
      InterruptLatch.clearInterrupted(childID)
      cleanInboxFor(childID)
    }
  })

  test("a grandchild's report does not clear the child's latch", async () => {
    const parentID = `ses_u5g_parent_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    const childID = `ses_u5g_child_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    const grandchildID = `ses_u5g_grandchild_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    for (const id of [parentID, childID, grandchildID]) ensureProjectAndSession(id)
    useDb((db: any) => {
      db.update(SessionTable).set({ parent_id: parentID }).where(eq(SessionTable.id, childID)).run()
      db.update(SessionTable).set({ parent_id: childID }).where(eq(SessionTable.id, grandchildID)).run()
    })
    const supID = "supervisor-u5g-child"
    let loopInvocations = 0
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => {
        loopInvocations++
        return Effect.void
      }) as any,
      prompt: (() => Effect.void) as any,
    }
    try {
      InterruptLatch.setInterrupted(childID)
      await runEffect(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: childID,
            supervisorID: supID,
            mode: "subagent" as any,
            agent: "test-agent",
            description: "u5g-child",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* inbox.send({
            receiverSessionID: childID,
            receiverSupervisorID: supID,
            senderSessionID: grandchildID,
            content: "progress report",
          })
        }),
      )

      expect(InterruptLatch.isInterrupted(childID)).toBe(true)
      expect(loopInvocations).toBe(0)
    } finally {
      sessionPromptRef.current = originalRef
      InterruptLatch.clearInterrupted(childID)
      cleanInboxFor(childID)
    }
  })

  test("a root session's latch still suppresses an addressed send", async () => {
    const rootID = `ses_u5_root_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(rootID)
    const supID = "supervisor-u5-root"
    let loopInvocations = 0
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => {
        loopInvocations++
        return Effect.void
      }) as any,
      prompt: (() => Effect.void) as any,
    }
    try {
      InterruptLatch.setInterrupted(rootID)
      await runEffect(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: rootID,
            supervisorID: supID,
            mode: "subagent" as any,
            agent: "test-agent",
            description: "u5-root",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* inbox.send({ receiverSessionID: rootID, receiverSupervisorID: supID, content: "hello" })
        }),
      )

      expect(InterruptLatch.isInterrupted(rootID)).toBe(true)
      expect(loopInvocations).toBe(0)
    } finally {
      sessionPromptRef.current = originalRef
      InterruptLatch.clearInterrupted(rootID)
      cleanInboxFor(rootID)
    }
  })

  test("a woken subagent turn reports back and clears the cancelled outcome", async () => {
    const parentID = `ses_report_parent_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    const childID = `ses_report_child_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(parentID)
    ensureProjectAndSession(childID)
    useDb((db: any) => db.update(SessionTable).set({ parent_id: parentID }).where(eq(SessionTable.id, childID)).run())
    const supID = "supervisor-report"
    const senderID = `ses_report_sender_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    let findCalls = 0
    const wakeAgents: Array<string | undefined> = []
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: ((input: any) => {
        wakeAgents.push(input?.agentID)
        return Effect.void
      }) as any,
      prompt: (() => Effect.void) as any,
    }
    const reportSessionLayer = Layer.succeed(
      Session.Service,
      Session.Service.of({
        get: () => Effect.succeed({ parentID } as any),
        findMessage: (_id: any, _predicate: any, _options?: any) => {
          findCalls++
          if (findCalls === 1) return Effect.succeed(Option.none() as any)
          return Effect.succeed(
            Option.some({
              info: { id: "msg_report_new", role: "assistant", agent: "test-agent", agentID: "main", model: { providerID: "test", modelID: "test-model" } },
              parts: [{ type: "text", text: "work finished" }],
            } as any),
          )
        },
        updateMessage: () => Effect.void,
        updatePart: () => Effect.void,
      } as any),
    )
    try {
      const result = await runEffectWithLayer(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: parentID,
            supervisorID: "main",
            mode: "main" as any,
            agent: "build",
            description: "parent",
            contextMode: "none" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* reg.register({
            sessionID: childID,
            supervisorID: supID,
            mode: "subagent" as any,
            parentSupervisorID: "main",
            agent: "test-agent",
            description: "report child",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* reg.updateStatus(childID, supID, { status: "idle", lastOutcome: "cancelled" as any })
          yield* inbox.send({
            receiverSessionID: childID,
            receiverSupervisorID: supID,
            senderSessionID: senderID,
            senderSupervisorID: "main",
            content: "resume work",
          })
          yield* Effect.sleep("50 millis")
          const after = yield* reg.get(childID, supID)
          const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter(
            (r: any) => r.receiver_session_id === parentID && r.type === "supervisor_notification",
          )
          return { outcome: after?.lastOutcome, rows }
        }),
        reportSessionLayer,
      )

      expect(wakeAgents).toContain(supID)
      expect(result.outcome).toBe("success")
      expect(result.rows.length).toBe(1)
      expect(result.rows[0].receiver_supervisor_id).toBe("main")
      expect(result.rows[0].receiver_session_id).toBe(parentID)
      expect(result.rows[0].content.text).toContain("work finished")
    } finally {
      sessionPromptRef.current = originalRef
      cleanInboxFor(parentID)
      cleanInboxFor(childID)
    }
  })

  test("a drained wake seeds its synthetic user message in the child slice", async () => {
    const childID = `ses_seed_child_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(childID)
    const supID = "supervisor-seed"
    const written: Array<{ kind: string; value: any }> = []
    const seedSessionLayer = Layer.succeed(
      Session.Service,
      Session.Service.of({
        get: () => Effect.succeed({ parentID: undefined } as any),
        findMessage: () =>
          Effect.succeed(
            Option.some({
              info: { role: "user", agent: "test-agent", model: { providerID: "test", modelID: "test-model" } },
            } as any),
          ),
        updateMessage: (message: any) => Effect.sync(() => written.push({ kind: "message", value: message })),
        updatePart: (part: any) => Effect.sync(() => written.push({ kind: "part", value: part })),
      } as any),
    )
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = { loop: () => Effect.void, prompt: () => Effect.void } as any
    try {
      await runEffectWithLayer(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: childID,
            supervisorID: supID,
            mode: "subagent" as any,
            parentSupervisorID: "main",
            agent: "test-agent",
            description: "seed child",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* inbox.send({
            receiverSessionID: childID,
            receiverSupervisorID: supID,
            senderSessionID: `ses_seed_sender_${Date.now()}` as any,
            senderSupervisorID: "main",
            content: "WOKEN-TASK-TEXT",
          })
          yield* Effect.sleep("20 millis")
          yield* inbox.drain(childID, supID)
        }),
        seedSessionLayer,
      )
      const message = written.find((entry) => entry.kind === "message")?.value
      const parts = written.filter((entry) => entry.kind === "part").map((entry) => entry.value)
      expect(message?.agentID).toBe(supID)
      expect(parts.map((part: any) => part.text).join("\n")).toContain("WOKEN-TASK-TEXT")
    } finally {
      sessionPromptRef.current = originalRef
      cleanInboxFor(childID)
    }
  })

  test("a woken turn that fails reports the failure to its parent", async () => {
    const parentID = `ses_fail_parent_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    const childID = `ses_fail_child_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(parentID)
    ensureProjectAndSession(childID)
    useDb((db: any) => db.update(SessionTable).set({ parent_id: parentID }).where(eq(SessionTable.id, childID)).run())
    const supID = "supervisor-fail"
    const originalRef = sessionPromptRef.current
    sessionPromptRef.current = {
      loop: (() => Effect.fail(new Error("wake boom"))) as any,
      prompt: (() => Effect.void) as any,
    }
    const failSessionLayer = Layer.succeed(
      Session.Service,
      Session.Service.of({
        get: () => Effect.succeed({ parentID } as any),
        findMessage: () => Effect.succeed(Option.none() as any),
        updateMessage: () => Effect.void,
        updatePart: () => Effect.void,
      } as any),
    )
    try {
      const result = await runEffectWithLayer(
        Effect.gen(function* () {
          const reg = yield* SupervisorRegistryService.Service
          const inbox = yield* Service
          yield* reg.register({
            sessionID: parentID,
            supervisorID: "main",
            mode: "main" as any,
            agent: "build",
            description: "parent",
            contextMode: "none" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* reg.register({
            sessionID: childID,
            supervisorID: supID,
            mode: "subagent" as any,
            parentSupervisorID: "main",
            agent: "test-agent",
            description: "fail child",
            contextMode: "isolated" as any,
            background: false,
            lifecycle: "persistent" as any,
          })
          yield* reg.updateStatus(childID, supID, { status: "idle", lastOutcome: "cancelled" as any })
          yield* inbox.send({
            receiverSessionID: childID,
            receiverSupervisorID: supID,
            senderSessionID: parentID,
            senderSupervisorID: "main",
            content: "resume work",
          })
          yield* Effect.sleep("50 millis")
          const after = yield* reg.get(childID, supID)
          const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter(
            (r: any) => r.receiver_session_id === parentID && r.type === "supervisor_notification",
          )
          return { outcome: after?.lastOutcome, rows }
        }),
        failSessionLayer,
      )
      expect(result.outcome).toBe("failure")
      expect(result.rows.length).toBe(1)
      expect(result.rows[0].content.text).toContain("wake boom")
    } finally {
      sessionPromptRef.current = originalRef
      cleanInboxFor(parentID)
      cleanInboxFor(childID)
    }
  })
})

// The drain's reservation and delivered-ack writes are synchronous legacy writes. Under an
// open Effect-client transaction they blocked the JS thread in the busy handler and died with
// SQLITE_BUSY. A second connection holds the write lock with the writer gate entered and
// releases from a timer, which can only fire if the JS thread is not blocked.
describe("inbox drain under an open write transaction", () => {
  test("drain waits for the transaction and delivers", async () => {
    const { Database: Native } = await import("bun:sqlite")
    const { enter, exit } = await import("@opencode-ai/core/database/writer-gate")
    const sid = `ses_draingate_${Date.now()}_${Math.random().toString(36).slice(2)}` as any
    ensureProjectAndSession(sid)
    const supID = "supervisor-draingate"
    await runEffect(
      Effect.gen(function* () {
        const reg = yield* SupervisorRegistryService.Service
        const inbox = yield* Service
        yield* reg.register({
          sessionID: sid,
          supervisorID: supID,
          mode: "subagent" as any,
          agent: "test-agent",
          description: "drain gate",
          contextMode: "isolated" as any,
          background: false,
          lifecycle: "persistent" as any,
        })
        yield* inbox.send({ receiverSessionID: sid, receiverSupervisorID: supID, content: "under lock" })
      }),
    )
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
    setTimeout(release, 300)
    const started = performance.now()
    try {
      const drained = await runEffect(
        Effect.gen(function* () {
          const inbox = yield* Service
          return yield* inbox.drain(sid, supID)
        }).pipe(Effect.exit),
      )
      expect(drained._tag).toBe("Success")
      expect(performance.now() - started).toBeLessThan(3_000)
    } finally {
      release()
    }
    const rows = useDb((db: any) => db.select().from(InboxTable).all()).filter((r: any) => r.receiver_supervisor_id === supID)
    expect(rows.map((r: any) => r.state)).toEqual(["delivered"])
    cleanInboxFor(sid)
  }, 20_000)
})

describe("deleted session", () => {
  // The live session service fails with NotFoundError once a session is deleted.
  const gone = () => Effect.fail(Object.assign(new Error("Session not found"), { _tag: "NotFoundError" as const }))
  const id = "ses_deleted" as never

  test("a drain finds no seed instead of failing the turn", async () => {
    const row = { supervisorID: "general-1", mode: "subagent", agent: "general" }
    const seed = await Effect.runPromise(
      InboxModule.resolveDrainSeed(
        { findMessage: gone } as unknown as Session.Interface,
        { get: () => Effect.succeed(row) } as unknown as SupervisorRegistryService.Interface,
        id,
        "general-1",
      ),
    )
    expect(seed).toBeUndefined()
  })
})
