// D13: the task board lives at the session tree root. A subagent spawned from a
// child session binds a root-owned task; auto-start must resolve the root, not
// the immediate parent, or the task stays open forever.

import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Supervisor } from "@opencode-ai/supervisor/spawn"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Session } from "@/session/session"
import { allowAll, it, useServerConfig } from "./supervisor-test-harness"

describe("nested task auto-start", () => {
  it.instance("starts the root-owned task when spawned from a child session", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig()
      const sessions = yield* Session.Service
      const tasks = yield* TaskRegistry.Service
      const supervisor = yield* Supervisor.Service

      const root = yield* sessions.create({ title: "nested root", permission: allowAll })
      const depth1 = yield* sessions.create({ title: "nested depth1", parentID: root.id, permission: allowAll })
      const task = yield* tasks.create({ session_id: root.id, summary: "root-owned task" })

      yield* llm.text("ok")
      yield* supervisor.spawn({
        mode: "subagent",
        sessionID: depth1.id,
        agentType: "explore",
        description: "nested probe",
        task: "A short nested task",
        context: "none",
        tools: "INHERIT",
        background: true,
        lifecycle: "ephemeral",
        task_id: task.id,
      })

      const after = yield* tasks.get({ session_id: root.id, id: task.id })
      expect(after?.status).toBe("in_progress")
      expect(after?.owner).toBeDefined()
    }),
  )
})
