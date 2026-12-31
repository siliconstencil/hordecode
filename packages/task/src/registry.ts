import { Context, Effect, Layer } from "effect"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { Database, and, eq, isNull, or, gt, type SQL } from "@opencode-ai/core/storage"
import { Bus } from "@opencode-ai/bus"
import { Config } from "@opencode-ai/core/config/index"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { TaskTable, TaskEventTable } from "./task.sql"
import type { Task, TaskEvent } from "./schema"
import { Created as TaskCreated, Updated as TaskUpdated, type UpdatedKind } from "./events"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"

const DAY_MS = 24 * 60 * 60 * 1000

// Shared recovery message for every mutate-by-id miss, so the agent learns one
// pattern. Wrapped in RecoverableError at each call site so the TUI mutes it
// (agent-recoverable) while the guidance still reaches the model.
const notFoundMessage = (id: string) =>
  `Task ${id} not found. Use \`task list\` to see valid task IDs, or \`task create\` to add one.`

type TaskRow = typeof TaskTable.$inferSelect
type TaskEventRow = typeof TaskEventTable.$inferSelect

function fromTaskRow(row: TaskRow): Task {
  return {
    id: row.id,
    session_id: row.session_id as SessionID,
    parent_task_id: row.parent_task_id ?? undefined,
    status: row.status,
    summary: row.summary,
    owner: row.owner ?? undefined,
    created_at: row.created_at,
    last_event_at: row.last_event_at,
    ended_at: row.ended_at ?? undefined,
    cleanup_after: row.cleanup_after ?? undefined,
  }
}

function fromEventRow(row: TaskEventRow): TaskEvent {
  return {
    id: row.id,
    task_id: row.task_id,
    at: row.at,
    kind: row.kind as TaskEvent["kind"],
    summary: row.summary ?? undefined,
  }
}

function nextChildId(parentId: string | undefined, siblings: string[]): string {
  const prefix = parentId ? `${parentId}.` : "T"
  const used = siblings
    .filter((s) => (parentId ? s.startsWith(prefix) : /^T\d+$/.test(s)))
    .map((s) => {
      const tail = s.slice(prefix.length)
      return /^\d+$/.test(tail) ? Number(tail) : 0
    })
  const next = used.length > 0 ? Math.max(...used) + 1 : 1
  return `${prefix}${next}`
}

export interface Interface {
  readonly create: (input: {
    session_id: SessionID
    summary: string
    parent_id?: string
    owner?: string
  }) => Effect.Effect<Task>

  readonly list: (input: {
    session_id?: SessionID
    status?: Task["status"]
    owner?: string
    include_terminal?: boolean
    include_archived?: boolean
  }) => Effect.Effect<Task[]>

  readonly get: (input: { session_id: SessionID; id: string }) => Effect.Effect<Task | undefined>

  readonly block: (input: { session_id: SessionID; id: string; event_summary?: string }) => Effect.Effect<Task>
  readonly unblock: (input: { session_id: SessionID; id: string; event_summary?: string }) => Effect.Effect<Task>
  readonly done: (input: { session_id: SessionID; id: string; event_summary?: string }) => Effect.Effect<Task>
  readonly abandon: (input: { session_id: SessionID; id: string; event_summary?: string }) => Effect.Effect<Task>
  readonly rename: (input: { session_id: SessionID; id: string; summary: string }) => Effect.Effect<Task>

  readonly start: (input: { session_id: SessionID; id: string; owner?: string; event_summary?: string }) => Effect.Effect<Task>

  readonly events: (input: { session_id: SessionID; task_id: string }) => Effect.Effect<TaskEvent[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/TaskRegistry") {}

export const layer: Layer.Layer<Service, never, Bus.Service | Config.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service

    const cleanupAfter = Effect.fn("TaskRegistry.cleanupAfter")(function* (now: number) {
      const cfg = yield* config.get()
      const days = cfg.checkpoint?.task_archive_days ?? cfg.checkpoint?.task_cleanup_days ?? 7
      return now + days * DAY_MS
    })

    const insertEvent = (
      session_id: SessionID,
      task_id: string,
      kind: TaskEvent["kind"],
      summary: string | undefined,
      now: number,
    ) => {
      Database.use((db) =>
        db
          .insert(TaskEventTable)
          .values({ session_id, task_id, at: now, kind, summary: summary ?? null })
          .run(),
      )
    }

    const publishCreated = (task: Task) =>
      // Task.session_id is string; events expect SessionID brand (schema.ts:13 vs events.ts:9)
      Effect.runFork(bus.publish(TaskCreated, { sessionID: task.session_id as SessionID, task }))

    const publishUpdated = (task: Task, kind: UpdatedKind) =>
      // Task.session_id is string; events expect SessionID brand (schema.ts:13 vs events.ts:24)
      Effect.runFork(bus.publish(TaskUpdated, { sessionID: task.session_id as SessionID, task, kind }))

    const create = Effect.fn("TaskRegistry.create")(function* (input: {
      session_id: SessionID
      summary: string
      parent_id?: string
      owner?: string
    }) {
      // Task writes are sync legacy writes on every task tool call: wait for an open
      // Effect-client transaction before the read-then-write stretch, never between
      // them (create derives the id from the sibling read).
      yield* waitWriterIdle("task.create")
      const now = Date.now()
      const siblings = Database.use((db) =>
        db
          .select({ id: TaskTable.id })
          .from(TaskTable)
          .where(
            and(
              eq(TaskTable.session_id, input.session_id),
              input.parent_id ? eq(TaskTable.parent_task_id, input.parent_id) : isNull(TaskTable.parent_task_id),
            ),
          )
          .all(),
      )
      const id = nextChildId(
        input.parent_id,
        siblings.map((s) => s.id),
      )

      const row: TaskRow = {
        id,
        session_id: input.session_id,
        parent_task_id: input.parent_id ?? null,
        status: "open",
        summary: input.summary,
        owner: input.owner ?? null,
        created_at: now,
        last_event_at: now,
        ended_at: null,
        cleanup_after: null,
      }
      Database.use((db) => db.insert(TaskTable).values(row).run())
      insertEvent(input.session_id, id, "created", undefined, now)
      const task = fromTaskRow(row)
      publishCreated(task)
      return task
    })

    const list = Effect.fn("TaskRegistry.list")(function* (input: {
      session_id?: SessionID
      status?: Task["status"]
      owner?: string
      include_terminal?: boolean
      include_archived?: boolean
    }) {
      const now = Date.now()
      const conds: SQL[] = []
      if (input.session_id) conds.push(eq(TaskTable.session_id, input.session_id))
      if (input.status) conds.push(eq(TaskTable.status, input.status))
      if (input.owner) conds.push(eq(TaskTable.owner, input.owner))
      if (!input.include_terminal) {
        const nonTerminal = or(
          eq(TaskTable.status, "open"),
          eq(TaskTable.status, "in_progress"),
          eq(TaskTable.status, "blocked"),
        )
        if (nonTerminal) conds.push(nonTerminal)
      }
      if (!input.include_archived) {
        const notArchived = or(isNull(TaskTable.cleanup_after), gt(TaskTable.cleanup_after, now))
        if (notArchived) conds.push(notArchived)
      }
      const where = conds.length > 0 ? and(...conds) : undefined
      const rows = Database.use((db) =>
        db.select().from(TaskTable).where(where).orderBy(TaskTable.created_at).all(),
      )
      return rows.map(fromTaskRow)
    })

    const get = Effect.fn("TaskRegistry.get")(function* (input: { session_id: SessionID; id: string }) {
      const row = Database.use((db) =>
        db
          .select()
          .from(TaskTable)
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .get(),
      )
      return row ? fromTaskRow(row) : undefined
    })

    const events = Effect.fn("TaskRegistry.events")(function* (input: { session_id: SessionID; task_id: string }) {
      const rows = Database.use((db) =>
        db
          .select()
          .from(TaskEventTable)
          .where(and(eq(TaskEventTable.session_id, input.session_id), eq(TaskEventTable.task_id, input.task_id)))
          .orderBy(TaskEventTable.at)
          .all(),
      )
      return rows.map(fromEventRow)
    })

    // block/unblock/done/abandon/rename

    const block = Effect.fn("TaskRegistry.block")(function* (input: {
      session_id: SessionID
      id: string
      event_summary?: string
    }) {
      yield* waitWriterIdle("task.block")
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      const now = Date.now()
      Database.use((db) =>
        db
          .update(TaskTable)
          .set({ status: "blocked", last_event_at: now })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "blocked", input.event_summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "blocked")
      return updated
    })

    const unblock = Effect.fn("TaskRegistry.unblock")(function* (input: {
      session_id: SessionID
      id: string
      event_summary?: string
    }) {
      yield* waitWriterIdle("task.unblock")
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      const now = Date.now()
      Database.use((db) =>
        db
          .update(TaskTable)
          .set({ status: "open", last_event_at: now })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "unblocked", input.event_summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "unblocked")
      return updated
    })

    const start = Effect.fn("TaskRegistry.start")(function* (input: {
      session_id: SessionID
      id: string
      owner?: string
      event_summary?: string
    }) {
      yield* waitWriterIdle("task.start")
      const now = Date.now()
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))

      // Terminal states are final. Auto-start makes start() a structural side-effect of
      // every supervisor spawn, so a stale/reused task_id (ReAct re-entry, verification rerun,
      // operator typo colliding with an old TID) must NOT silently resurrect a
      // done/abandoned task. done()/abandon() stamp ended_at + cleanup_after; start()
      // does not clear them, so resurrection would leave a self-contradictory row
      // (status=in_progress yet carrying ended_at/cleanup_after) that list() drops from
      // the active set the moment the old archive window elapses. No-op and warn instead.
      if (existing.status === "done" || existing.status === "abandoned") {
        yield* Effect.logWarning(`refusing to start terminal task ${input.id} (status=${existing.status})`)
        return existing
      }

      // Idempotent re-start by the same owner is a no-op: re-emitting `started` would
      // spam the task_event log and the SSE/TUI stream for zero state change. A
      // *different* owner is a genuine hand-off (replacement supervisor picking up the task)
      // and falls through to update owner + re-emit.
      // isSubagent ownership guard: a subagent starting a task owned by
      // another supervisor must NOT steal ownership -- the completion gate
      // filters by owner, so accidental hand-off traps the subagent in re-entry.
      // Keep original owner when a subagent tries to start someone else's task.
      const caller = input.owner
      const isSubagent = caller !== undefined && caller !== "main"
      const keepOwner = isSubagent && existing.owner != null && existing.owner !== caller
      const owner = keepOwner ? existing.owner : (input.owner ?? existing.owner)
      if (existing.status === "in_progress" && owner === existing.owner) return existing

      Database.use((db) =>
        db
          .update(TaskTable)
          .set({ status: "in_progress", owner: owner ?? null, last_event_at: now })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "started", input.event_summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "started")
      return updated
    })

    const done = Effect.fn("TaskRegistry.done")(function* (input: {
      session_id: SessionID
      id: string
      event_summary?: string
    }) {
      yield* waitWriterIdle("task.done")
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      const now = Date.now()
      const cleanup = yield* cleanupAfter(now)
      Database.use((db) =>
        db
          .update(TaskTable)
          .set({
            status: "done",
            ended_at: now,
            cleanup_after: cleanup,
            last_event_at: now,
          })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "done", input.event_summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "done")
      return updated
    })

    const abandon = Effect.fn("TaskRegistry.abandon")(function* (input: {
      session_id: SessionID
      id: string
      event_summary?: string
    }) {
      yield* waitWriterIdle("task.abandon")
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      const now = Date.now()
      const cleanup = yield* cleanupAfter(now)
      Database.use((db) =>
        db
          .update(TaskTable)
          .set({
            status: "abandoned",
            ended_at: now,
            cleanup_after: cleanup,
            last_event_at: now,
          })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "abandoned", input.event_summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "abandoned")
      return updated
    })

    const rename = Effect.fn("TaskRegistry.rename")(function* (input: {
      session_id: SessionID
      id: string
      summary: string
    }) {
      yield* waitWriterIdle("task.rename")
      const existing = yield* get({ session_id: input.session_id, id: input.id })
      if (!existing) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      const now = Date.now()
      Database.use((db) =>
        db
          .update(TaskTable)
          .set({ summary: input.summary, last_event_at: now })
          .where(and(eq(TaskTable.session_id, input.session_id), eq(TaskTable.id, input.id)))
          .run(),
      )
      insertEvent(input.session_id, input.id, "renamed", input.summary, now)
      const updated = yield* get({ session_id: input.session_id, id: input.id })
      if (!updated) return yield* Effect.die(new RecoverableError(notFoundMessage(input.id)))
      publishUpdated(updated, "renamed")
      return updated
    })

    return Service.of({
      create,
      list,
      get,
      events,
      block,
      unblock,
      done,
      abandon,
      rename,
      start,
    })
  }),
)

export * as TaskRegistry from "./registry"
