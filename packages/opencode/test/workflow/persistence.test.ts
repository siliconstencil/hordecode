import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { SessionID } from "@opencode-ai/core/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { Database as StorageDb } from "@opencode-ai/core/storage"
import { WorkflowPersistence } from "@opencode-ai/workflow/persistence"
import { it } from "../lib/effect"

// workflow_run.session_id FKs to session.id with PRAGMA foreign_keys = ON, and
// session.project_id FKs to project.id. Seed the parent chain before recordStart
// inserts the run row. The test DB is per-process, so unique ids per scenario
// keep the shared file from colliding across cases.
const seedParents = (sessionID: SessionID, projectID: string, directory: string) =>
  Effect.gen(function* () {
    yield* Effect.sync(() =>
      StorageDb.use((db: any) =>
        db
          .insert(ProjectTable)
          .values({ id: projectID, worktree: directory, sandboxes: [] })
          .onConflictDoNothing()
          .run(),
      ),
    )
    yield* Effect.sync(() =>
      StorageDb.use((db: any) =>
        db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: projectID,
            slug: "persistence",
            directory,
            title: "persistence test",
            version: "0.2.0",
          })
          .onConflictDoNothing()
          .run(),
      ),
    )
  })

describe("WorkflowPersistence.recordStart", () => {
  it.effect("re-stamps script_sha on a resume with a changed script", () =>
    Effect.gen(function* () {
      const runID = `wf_persist-sha-${process.pid}`
      const sessionID = SessionID.descending(`ses_persist_sha_${process.pid}`)
      yield* seedParents(sessionID, `proj-persist-sha-${process.pid}`, "/tmp/persist")

      yield* WorkflowPersistence.recordStart({
        runID,
        sessionID,
        name: "run",
        parentSupervisorID: "sup",
        scriptSha: "aaa",
      })
      yield* WorkflowPersistence.recordStart({
        runID,
        sessionID,
        name: "run",
        parentSupervisorID: "sup",
        scriptSha: "bbb",
      })

      const row = yield* WorkflowPersistence.load(runID)
      expect(row?.scriptSha).toBe("bbb")
    }),
  )

  it.effect("preserves the prior agent timeout when a resume omits it", () =>
    Effect.gen(function* () {
      const runID = `wf_persist-timeout-${process.pid}`
      const sessionID = SessionID.descending(`ses_persist_timeout_${process.pid}`)
      yield* seedParents(sessionID, `proj-persist-timeout-${process.pid}`, "/tmp/persist")

      yield* WorkflowPersistence.recordStart({
        runID,
        sessionID,
        name: "run",
        parentSupervisorID: "sup",
        agentTimeoutMs: 1234,
      })
      yield* WorkflowPersistence.recordStart({
        runID,
        sessionID,
        name: "run",
        parentSupervisorID: "sup",
      })

      const row = yield* WorkflowPersistence.load(runID)
      expect(row?.agentTimeoutMs).toBe(1234)
    }),
  )
})

describe("WorkflowPersistence.writeScript", () => {
  it.effect("overwrites the script instead of appending a duplicate", () =>
    Effect.gen(function* () {
      const runID = `wf_writescript-${process.pid}`

      yield* WorkflowPersistence.writeScript(runID, "first body")
      yield* WorkflowPersistence.writeScript(runID, "second body")

      const body = yield* WorkflowPersistence.readScript(runID)
      expect(body).toBe("second body")
    }),
  )
})
