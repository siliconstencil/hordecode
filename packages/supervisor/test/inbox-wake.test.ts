// OC1 revision: there is no InboxArrived subscriber. The wake lives on the two
// paths that create an inbox row: Inbox.send (already built in) and the
// registry stuck scan's direct insert. These tests pin both:
//   1. one send -> exactly one loop call (no second wake from a subscriber);
//   2. a stuck insert -> exactly one loop call;
//   3. an interrupted receiver -> zero loop calls (user cancel wins).
// Real Bus/Registry/Inbox over the isolated DB; the session loop is a ref spy.

import "./preload"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect"
import { Bus } from "@opencode-ai/bus"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { Session } from "@opencode-ai/core/session"
import { SessionPrompt } from "@opencode-ai/core/session/prompt"
import { SessionRunState } from "@opencode-ai/core/session/run-state"
import { PluginV2 as Plugin } from "@opencode-ai/core/plugin"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Agent } from "@opencode-ai/agent/agent"
import { Config } from "@opencode-ai/core/config/index"
import { Inbox } from "@opencode-ai/inbox"
import { InboxTable } from "@opencode-ai/inbox/inbox.sql"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import * as InterruptLatch from "@opencode-ai/inbox/interrupt-latch"
import { SupervisorRegistryTable } from "../src/supervisor.sql"
import { layer as registryLayer } from "../src/registry"
import * as Supervisor from "../src/spawn"
import { FailureClassifier } from "../src/failure-classifier"
import { attachWith } from "@opencode-ai/core/effect/run-service"
import type { InstanceContext } from "@opencode-ai/project/instance"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { and, eq } from "drizzle-orm"

const PROJECT_ID = "proj_stuck_wake"
const TEST_INSTANCE: InstanceContext = {
  directory: "/tmp/sv-stuck-wake",
  worktree: "/tmp/sv-stuck-wake",
  project: { id: PROJECT_ID as never, worktree: "/tmp/sv-stuck-wake", time: { created: 1, updated: 1 }, sandboxes: [] },
}

const loops: Array<{ sessionID: string; agentID: string }> = []

function fakeDeps(scope: Scope.Scope) {
  return Layer.mergeAll(
    Bus.layer,
    Layer.succeed(Scope.Scope, scope),
    Layer.succeed(Session.Service, { get: () => Effect.succeed({ parentID: undefined } as never) } as never),
    Layer.succeed(Agent.Service, {} as never),
    Layer.succeed(SessionPrompt.Service, {} as never),
    Layer.succeed(SessionRunState.Service, {} as never),
    Layer.succeed(Plugin.Service, {} as never),
    Layer.succeed(TaskRegistry.Service, {} as never),
    Layer.succeed(Config.Service, { get: () => Effect.succeed({}) } as never),
  )
}

function makeRuntime(scope: Scope.Scope) {
  const deps = fakeDeps(scope)
  const registry = Layer.provide(registryLayer, deps)
  const inbox = Layer.provide(Inbox.layer, Layer.merge(deps, registry))
  return ManagedRuntime.make(
    Supervisor.layer.pipe(
      Layer.provideMerge(registry),
      Layer.provideMerge(inbox),
      Layer.provideMerge(deps),
      Layer.provide(Layer.succeed(FailureClassifier.Service, FailureClassifier.Service.of({ retryable: () => false }))),
    ),
  )
}

function seedBase(sessionID: SessionID, parentID: SessionID | null, supervisorID?: string) {
  const now = Date.now()
  Database.use((db: any) => {
    db.insert(ProjectTable)
      .values({ id: PROJECT_ID, worktree: TEST_INSTANCE.directory, vcs: "git", sandboxes: [], time_created: now, time_updated: now } as any)
      .onConflictDoNothing()
      .run()
    const base = { project_id: PROJECT_ID, directory: TEST_INSTANCE.directory, version: "1", time_created: now, time_updated: now }
    db.insert(SessionTable).values({ ...base, id: sessionID, slug: sessionID, title: sessionID, parent_id: parentID } as any).onConflictDoNothing().run()
    if (supervisorID) {
      db.insert(SupervisorRegistryTable)
        .values({
          session_id: sessionID,
          supervisor_id: supervisorID,
          mode: parentID ? "subagent" : "main",
          parent_supervisor_id: parentID ? "main" : null,
          status: "idle",
          lifecycle: "persistent",
          agent: "main",
          description: "wake receiver",
          context_mode: "none",
          background: false,
          last_turn_time: now,
          last_activity_time: null,
          turn_count: 0,
          instance_id: "wake-receiver-instance",
          time_created: now,
          time_updated: now,
        } as any)
        .onConflictDoNothing()
        .run()
    }
  })
}

function seedStuck(childID: SessionID, parentID: SessionID) {
  const old = Date.now() - 10 * 60_000
  // supervisor_registry.session_id references session (2270564670): the session rows come first.
  seedBase(childID, parentID)
  Database.use((db: any) => {
    db.insert(SupervisorRegistryTable)
      .values({
        session_id: childID,
        supervisor_id: "general-stuck-wake",
        mode: "subagent",
        parent_supervisor_id: "main",
        status: "running",
        lifecycle: "ephemeral",
        agent: "general",
        description: "stuck wake child",
        context_mode: "none",
        background: true,
        last_turn_time: old,
        last_activity_time: old,
        turn_count: 1,
        // Foreign live owner: the spawn watchdog must leave this row to the
        // registry scan (the path under test).
        instance_id: "foreign-live-instance",
        time_created: old,
        time_updated: Date.now(),
      } as any)
      .onConflictDoNothing()
      .run()
  })
  seedBase(parentID, null, "main")
}

function stuckRows(receiverID: SessionID) {
  return Database.use((db: any) =>
    db
      .select({ id: InboxTable.id, state: InboxTable.state })
      .from(InboxTable)
      .where(and(eq(InboxTable.receiver_session_id, receiverID as any), eq(InboxTable.type, "supervisor.stuck")))
      .all(),
  ) as Array<{ id: string; state: string }>
}

async function waitFor(check: () => boolean, steps = 60) {
  for (let i = 0; i < steps && !check(); i++) await new Promise((r) => setTimeout(r, 50))
}

beforeAll(() => {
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
    db.run(`CREATE TABLE IF NOT EXISTS "inbox" (
      "id" text PRIMARY KEY NOT NULL, "receiver_session_id" text NOT NULL REFERENCES "session"("id") ON DELETE CASCADE,
      "receiver_supervisor_id" text NOT NULL, "sender_session_id" text, "sender_supervisor_id" text,
      "type" text NOT NULL DEFAULT 'text', "content" text NOT NULL,
      "state" text DEFAULT 'queued' NOT NULL, "delivery_message_id" text, "delivered_at" integer,
      "created_at" integer NOT NULL)`)
  })
})

afterEach(() => {
  sessionPromptRef.current = undefined
  loops.length = 0
})

afterAll(() => {
  InterruptLatch.clearInterrupted("ses_wake_interrupted" as SessionID)
})

describe("OC1 wake paths", () => {
  test("one send produces exactly one loop call", async () => {
    const sessionID = "ses_wake_send" as SessionID
    seedBase(sessionID, null, "main")
    sessionPromptRef.current = {
      loop: (input) => Effect.sync(() => (loops.push(input), {} as never)),
      prompt: () => Effect.succeed({}),
    }
    const scope = await Effect.runPromise(Scope.make())
    const runtime = makeRuntime(scope)
    try {
      await runtime.runPromise(
        attachWith(
          Effect.gen(function* () {
            const inbox = yield* Inbox.Service
            yield* inbox.send({ receiverSessionID: sessionID, receiverSupervisorID: "main", content: "hello" })
          }),
          { instance: TEST_INSTANCE },
        ),
      )
      await waitFor(() => loops.length >= 1)
      expect(loops.length).toBe(1)
    } finally {
      await runtime.dispose()
      await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
    }
  }, 20_000)

  test("a stuck insert produces exactly one loop call", async () => {
    const parentID = "ses_wake_stuck_parent" as SessionID
    const childID = "ses_wake_stuck_child" as SessionID
    seedStuck(childID, parentID)
    sessionPromptRef.current = {
      loop: (input) => Effect.sync(() => (loops.push(input), {} as never)),
      prompt: () => Effect.succeed({}),
    }
    const scope = await Effect.runPromise(Scope.make())
    const runtime = makeRuntime(scope)
    try {
      await runtime.runPromise(attachWith(Effect.void, { instance: TEST_INSTANCE }))
      await waitFor(() => stuckRows(parentID).length >= 1)
      await waitFor(() => loops.length >= 1)
      expect(stuckRows(parentID).length).toBe(1)
      expect(loops.length).toBe(1)
    } finally {
      await runtime.dispose()
      await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
    }
  }, 20_000)

  test("an interrupted receiver gets zero loop calls", async () => {
    const parentID = "ses_wake_interrupted" as SessionID
    const childID = "ses_wake_interrupted_child" as SessionID
    seedStuck(childID, parentID)
    sessionPromptRef.current = {
      loop: (input) => Effect.sync(() => (loops.push(input), {} as never)),
      prompt: () => Effect.succeed({}),
    }
    InterruptLatch.setInterrupted(parentID)
    const scope = await Effect.runPromise(Scope.make())
    const runtime = makeRuntime(scope)
    try {
      await runtime.runPromise(attachWith(Effect.void, { instance: TEST_INSTANCE }))
      await waitFor(() => stuckRows(parentID).length >= 1)
      await new Promise((r) => setTimeout(r, 300))
      expect(stuckRows(parentID).length).toBe(1)
      expect(loops.length).toBe(0)
    } finally {
      InterruptLatch.clearInterrupted(parentID)
      await runtime.dispose()
      await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
    }
  }, 20_000)
})
