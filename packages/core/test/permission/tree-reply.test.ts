// A permission reply is tree-scoped: an "always" recorded in one session closes the
// same pending ask in the rest of that session tree, but never in an unrelated tree.
// The test drives the real core Permission service against a real (in-memory) database.
import { describe, expect } from "bun:test"
import { Effect, Fiber, Option } from "effect"
import { Database, sql } from "@opencode-ai/core/storage"
import { Permission } from "@opencode-ai/core/permission/index"
import { PermissionID } from "@opencode-ai/core/permission/schema"
import { SessionID } from "@opencode-ai/core/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(Permission.defaultLayer)

const ROOT = SessionID.make("ses_tree_root")
const CHILD = SessionID.make("ses_tree_child")
const OTHER = SessionID.make("ses_tree_other")

const rootRequest = PermissionID.make("permission_tree_root")
const childRequest = PermissionID.make("permission_tree_child")
const otherRequest = PermissionID.make("permission_tree_other")

const setup = Effect.sync(() =>
  Database.use((db) => {
    db.run(
      sql.raw(
        "CREATE TABLE IF NOT EXISTS project (id text PRIMARY KEY, worktree text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, sandboxes text NOT NULL)",
      ),
    )
    db.run(
      sql.raw(
        "CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)",
      ),
    )
    db.run(
      sql.raw(
        "CREATE TABLE IF NOT EXISTS permission (project_id text PRIMARY KEY, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)",
      ),
    )
    db.run(
      sql.raw(
        "INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')",
      ),
    )
    for (const [id, parent] of [
      ["ses_tree_root", null],
      ["ses_tree_child", "ses_tree_root"],
      ["ses_tree_other", null],
    ] as const) {
      db.run(
        sql`INSERT OR REPLACE INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (${id}, 'global', ${parent}, ${id}, '/', 'test', 'test', 1, 1)`,
      )
    }
  }),
)

const ask = (sessionID: SessionID, id: PermissionID) => {
  const permission = Effect.gen(function* () {
    const service = yield* Permission.Service
    return yield* service.ask({
      id,
      sessionID,
      permission: "bash",
      patterns: ["ls"],
      metadata: {},
      always: ["ls"],
      ruleset: [],
      interactive: true,
    })
  })
  return permission
}

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const service = yield* Permission.Service
    for (let i = 0; i < 100; i++) {
      if ((yield* service.list()).length === count) return
      yield* Effect.sleep("10 millis")
    }
    throw new Error(`timed out waiting for ${count} pending permission request(s)`)
  })

describe("permission reply is tree-scoped", () => {
  it.live("an always reply in the root resolves the same ask across its tree only", () =>
    Effect.gen(function* () {
      yield* setup
      const service = yield* Permission.Service
      const rootFiber = yield* ask(ROOT, rootRequest).pipe(Effect.forkScoped)
      const childFiber = yield* ask(CHILD, childRequest).pipe(Effect.forkScoped)
      const otherFiber = yield* ask(OTHER, otherRequest).pipe(Effect.forkScoped)
      yield* waitForPending(3)

      yield* service.reply({ requestID: rootRequest, reply: "always" })

      yield* Fiber.join(rootFiber)
      const childExit = yield* Fiber.await(childFiber).pipe(Effect.timeoutOption("1 second"))
      expect(Option.isSome(childExit)).toBe(true)
      const otherExit = yield* Fiber.await(otherFiber).pipe(Effect.timeoutOption("200 millis"))
      expect(Option.isNone(otherExit)).toBe(true)
    }),
  )
})
