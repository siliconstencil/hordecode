delete process.env["OPENCODE_DB"]

import { describe, expect, it } from "bun:test"
import { Effect, ManagedRuntime } from "effect"
import { MessageID, SessionID } from "@/session/schema"
import { TaskTool } from "@/tool/task"
import { TodoWriteTool } from "@/tool/todo"
import type { Context } from "@/tool/tool"
import { mkdtempTmp } from "../fixture/fixture"

const { AppLayer } = await import("@/effect/app-runtime")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { TaskRegistry } = await import("@opencode-ai/task/registry")
const { TaskGate } = await import("@opencode-ai/task/gate")
const { Todo } = await import("@/session/todo")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { SessionTable } = await import("@opencode-ai/core/session/sql")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")

const dir = mkdtempTmp("taskbox-live-")

const runApp = <A, E>(body: Effect.Effect<A, E, any>) => {
  const rt = ManagedRuntime.make(AppLayer, { memoMap })
  return rt
    .runPromise(
      body.pipe(
        Effect.provide(TaskRegistry.layer),
        Effect.provideService(InstanceRef, {
          directory: dir,
          worktree: dir,
          project: {
            id: ProjectID.global,
            worktree: dir,
            time: { created: Date.now(), updated: Date.now() },
            sandboxes: [],
          },
        }),
        Effect.provideService(WorkspaceRef, undefined),
      ) as Effect.Effect<A, E, never>,
    )
    .finally(() => rt.dispose())
}

const seedSessions = (ids: { parent: SessionID; child: SessionID; grandchild: SessionID }) =>
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
      .onConflictDoNothing()
      .run()
    const now = Date.now()
    for (const [id, parent] of [
      [ids.parent, null],
      [ids.child, ids.parent],
      [ids.grandchild, ids.child],
    ] as const) {
      db.insert(SessionTable)
        .values({
          id,
          project_id: ProjectID.global,
          parent_id: parent,
          slug: "taskbox",
          directory: dir,
          title: "taskbox",
          version: "test",
          agent: "build",
          time_created: now,
          time_updated: now,
        })
        .onConflictDoNothing()
        .run()
    }
  })

const ctxFor = (sessionID: SessionID, supervisorID?: string): Context & { supervisorID?: string } => ({
  sessionID,
  messageID: MessageID.ascending(),
  agent: "build",
  supervisorID,
  abort: new AbortController().signal,
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

const runTask = (sessionID: SessionID, operation: object, supervisorID?: string) =>
  Effect.gen(function* () {
    const def = yield* (yield* TaskTool).init()
    return yield* def.execute({ operation } as never, ctxFor(sessionID, supervisorID))
  })

describe("task board in child sessions", () => {
  it("a child's bare create lands on the root board and the root list shows it", async () => {
    const parent = SessionID.make("ses-taskbox-parent")
    const child = SessionID.make("ses-taskbox-child")
    const grandchild = SessionID.make("ses-taskbox-grandchild")
    await runApp(
      Effect.gen(function* () {
        seedSessions({ parent, child, grandchild })
        const reg = yield* TaskRegistry.Service
        yield* runTask(grandchild, { action: "create", summary: "deep task" }, "general-1")
        const rootTasks = yield* reg.list({ session_id: parent })
        const childTasks = yield* reg.list({ session_id: child })
        expect(rootTasks.some((t) => t.summary === "deep task")).toBe(true)
        expect(rootTasks.find((t) => t.summary === "deep task")?.owner).toBe("general-1")
        expect(childTasks.some((t) => t.summary === "deep task")).toBe(false)
        const listed = yield* runTask(parent, { action: "list" })
        expect(listed.output).toContain("deep task")
      }),
    )
  })

  it("an explicit session_id still wins over the root walk", async () => {
    const parent = SessionID.make("ses-taskbox-parent2")
    const child = SessionID.make("ses-taskbox-child2")
    const grandchild = SessionID.make("ses-taskbox-grandchild2")
    await runApp(
      Effect.gen(function* () {
        seedSessions({ parent, child, grandchild })
        const reg = yield* TaskRegistry.Service
        yield* runTask(child, { action: "create", summary: "explicit board", session_id: child })
        expect((yield* reg.list({ session_id: child })).some((t) => t.summary === "explicit board")).toBe(true)
        expect((yield* reg.list({ session_id: parent })).some((t) => t.summary === "explicit board")).toBe(false)
      }),
    )
  })

  it("the root stop gate sees a child-owned open task on its board", async () => {
    const parent = SessionID.make("ses-taskbox-parent3")
    const child = SessionID.make("ses-taskbox-child3")
    const grandchild = SessionID.make("ses-taskbox-grandchild3")
    await runApp(
      Effect.gen(function* () {
        seedSessions({ parent, child, grandchild })
        yield* runTask(child, { action: "create", summary: "child open" }, "general-2")
        const decision = yield* TaskGate.decide({
          session_id: parent,
          owner: undefined,
          reactCount: 0,
          maxReact: 3,
          mode: "main",
        })
        expect(decision.needReentry).toBe(true)
        expect(decision.incompleteTasks).toHaveLength(1)
        expect(decision.reentryText).toContain("child open")
      }),
    )
  })

  it("todowrite persists the per-session checklist through the live layer", async () => {
    const parent = SessionID.make("ses-taskbox-parent4")
    const child = SessionID.make("ses-taskbox-child4")
    const grandchild = SessionID.make("ses-taskbox-grandchild4")
    await runApp(
      Effect.gen(function* () {
        seedSessions({ parent, child, grandchild })
        const def = yield* (yield* TodoWriteTool).init()
        yield* def.execute(
          {
            todos: [
              { content: "read the brief", status: "completed", priority: "high" },
              { content: "write the test", status: "in_progress", priority: "high" },
            ],
          } as never,
          ctxFor(child),
        )
        const stored = yield* (yield* Todo.Service).get(child)
        expect(stored.map((t) => t.content)).toEqual(["read the brief", "write the test"])
        expect(stored.map((t) => t.status)).toEqual(["completed", "in_progress"])
      }),
    )
  })
})
