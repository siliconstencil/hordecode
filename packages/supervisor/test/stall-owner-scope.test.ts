// Owner-scoped stall notification: only the owning session is notified.
//
// Two Supervisor layers built with separate memo maps (two ManagedRuntimes) share
// one isolated database. A supervisor row registered by runtime A belongs to A's
// registry instance. Both layers scan the same active row. Before the fix every
// process emits its own supervisor_notification(stalled); after it only the owner
// does. One stall episode == one inbox row.
//
// The fakes cover everything scanStalled/notifyStalled does not touch; the registry,
// bus, inbox and database are real (isolated DB via ./preload).

import "./preload"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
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
import { SupervisorRegistryTable } from "../src/supervisor.sql"
import { Service as RegistryService, layer as registryLayer } from "../src/registry"
import * as Supervisor from "../src/spawn"
import { FailureClassifier } from "../src/failure-classifier"
import { attachWith } from "@opencode-ai/core/effect/run-service"
import type { InstanceContext } from "@opencode-ai/project/instance"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { and, eq, like } from "drizzle-orm"

const PROJECT_ID = "proj_stall_owner"
const PARENT = "ses_stall_owner_parent" as SessionID
const CHILD = "ses_stall_owner_child" as SessionID
const CHILD_SUP = "general-stall-owner"

const TEST_INSTANCE: InstanceContext = {
  directory: "/tmp/sv-stall-owner",
  worktree: "/tmp/sv-stall-owner",
  project: {
    id: PROJECT_ID as never,
    worktree: "/tmp/sv-stall-owner",
    time: { created: 1, updated: 1 },
    sandboxes: [],
  },
}

function fakeDeps(scope: Scope.Scope) {
  return Layer.mergeAll(
    Bus.layer,
    Layer.succeed(Scope.Scope, scope),
    Layer.succeed(Session.Service, {
      get: () => Effect.succeed({ parentID: PARENT } as never),
    } as never),
    Layer.succeed(Agent.Service, {} as never),
    // scanStalled/notifyStalled never call SessionPrompt directly; the inbox wake
    // goes through sessionPromptRef, which is unset in this test.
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

const scopeA = await Effect.runPromise(Scope.make())
const scopeB = await Effect.runPromise(Scope.make())
const runtimeA = makeRuntime(scopeA)
const runtimeB = makeRuntime(scopeB)

const runA = <A, E>(effect: Effect.Effect<A, E, Supervisor.Service | RegistryService>) =>
  runtimeA.runPromise(attachWith(effect, { instance: TEST_INSTANCE }))
const runB = <A, E>(effect: Effect.Effect<A, E, Supervisor.Service | RegistryService>) =>
  runtimeB.runPromise(attachWith(effect, { instance: TEST_INSTANCE }))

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
    const now = Date.now()
    db.insert(ProjectTable)
      .values({ id: PROJECT_ID, worktree: "/tmp/sv-stall-owner", vcs: "git", sandboxes: [], time_created: now, time_updated: now } as any)
      .onConflictDoNothing()
      .run()
    const base = { project_id: PROJECT_ID, directory: "/tmp/sv-stall-owner", version: "1", time_created: now, time_updated: now }
    db.insert(SessionTable).values({ ...base, id: PARENT, slug: PARENT, title: "parent", parent_id: null } as any).onConflictDoNothing().run()
    db.insert(SessionTable).values({ ...base, id: CHILD, slug: CHILD, title: "child", parent_id: PARENT } as any).onConflictDoNothing().run()
    // Inbox.send resolves the receiver through the registry, so the parent's
    // "main" supervisor row must exist.
    db.insert(SupervisorRegistryTable)
      .values({
        session_id: PARENT,
        supervisor_id: "main",
        mode: "main",
        parent_supervisor_id: null,
        status: "idle",
        lifecycle: "persistent",
        agent: "main",
        description: "parent main",
        context_mode: "none",
        background: false,
        last_turn_time: now,
        last_activity_time: null,
        turn_count: 0,
        instance_id: "parent-main-instance",
        time_created: now,
        time_updated: now,
      } as any)
      .onConflictDoNothing()
      .run()
  })
})

afterAll(async () => {
  await runtimeA.dispose()
  await runtimeB.dispose()
  await Effect.runPromise(Scope.close(scopeA, Exit.void)).catch(() => undefined)
  await Effect.runPromise(Scope.close(scopeB, Exit.void)).catch(() => undefined)
})

describe("owner-scoped stall notification", () => {
  test("one stall episode produces exactly one notification across two Supervisor layers", async () => {
    // Runtime A registers the supervisor, so the row's instance_id is A's.
    await runA(
      Effect.gen(function* () {
        const reg = yield* RegistryService
        yield* reg.register({
          sessionID: CHILD,
          supervisorID: CHILD_SUP,
          mode: "subagent",
          parentSupervisorID: "main",
          agent: "general",
          description: "stall owner probe",
          contextMode: "none",
          background: true,
          lifecycle: "ephemeral",
        })
      }),
    )

    // Age the activity clock past DEFAULT_LIVENESS_STALL_MS (6 min).
    const old = Date.now() - 7 * 60_000
    Database.use((db: any) =>
      db
        .update(SupervisorRegistryTable)
        .set({ last_activity_time: old, last_turn_time: old, time_created: old })
        .where(
          and(
            eq(SupervisorRegistryTable.session_id, CHILD),
            eq(SupervisorRegistryTable.supervisor_id, CHILD_SUP),
          ),
        )
        .run(),
    )

    await runA(Effect.gen(function* () {
      const svc = yield* Supervisor.Service
      yield* svc.scanStalledOnce!()
    }))
    await runB(Effect.gen(function* () {
      const svc = yield* Supervisor.Service
      yield* svc.scanStalledOnce!()
    }))

    const rows = Database.use((db: any) =>
      db
        .select({ id: InboxTable.id })
        .from(InboxTable)
        .where(
          and(
            eq(InboxTable.type, "supervisor_notification"),
            eq(InboxTable.sender_supervisor_id, CHILD_SUP),
            like(InboxTable.content, "%appears stalled%"),
          ),
        )
        .all(),
    )
    expect(rows.length).toBe(1)
  }, 30_000)
})
