import { afterEach, beforeAll, describe, expect, it } from "bun:test"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import { Effect } from "effect"
import { buildDreamScope } from "../../src/session/dream-scope"

const seed = (id: string, directory: string, title = "work") => {
  Database.use((db) => {
    db.run(
      sql`INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')`,
    )
    db.run(
      sql`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (${id}, 'global', ${id}, ${directory}, ${title}, 'test', 1, 1)`,
    )
  })
}

beforeAll(() => {
  Database.use((db) => {
    db.run(
      sql`CREATE TABLE IF NOT EXISTS project (id text PRIMARY KEY, worktree text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, sandboxes text NOT NULL)`,
    )
    db.run(
      sql`CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)`,
    )
  })
})

afterEach(() => {
  Database.use((db) => db.run(sql`DELETE FROM session`))
})

describe("buildDreamScope", () => {
  it("keeps only the exact directory sessions and checkpoints", async () => {
    seed("ses_a", "/work/a")
    seed("ses_b", "/work/b")
    const scope = await Effect.runPromise(buildDreamScope({ directory: "/work/a", projectID: "global" as never }))
    expect(scope.sessionIDs.map(String)).toEqual(["ses_a"])
    expect(scope.block).toContain("/work/a")
    expect(scope.block).not.toContain("/work/b")
    expect(scope.block).not.toContain("- Glob `memory/sessions/*/checkpoint.md`")
  })
})
