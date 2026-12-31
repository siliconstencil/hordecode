// A background spawn's terminal notification must carry the same
// `Cost:` line the inbox wake path emits. The budget-exhausted failure
// is delivered through forkWork's `notify("failed")`, so that path is the one
// pinned here. Cancelled stays cost-free by design.
import "./preload"
import { beforeAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { spawnNotificationContent } from "../src/spawn"
import type { SessionID } from "@opencode-ai/core/session/schema"

const PROJECT_ID = "proj_fup1_cost"
const CHILD = "ses_fup1_cost_child" as SessionID
const GRANDCHILD = "ses_fup1_cost_grandchild" as SessionID
const SIBLING = "ses_fup1_cost_sibling" as SessionID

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
      "summary_files" integer, "summary_diffs" text, "metadata" text,
      "cost" real NOT NULL DEFAULT 0, "tokens_input" integer NOT NULL DEFAULT 0,
      "tokens_output" integer NOT NULL DEFAULT 0, "tokens_reasoning" integer NOT NULL DEFAULT 0,
      "tokens_cache_read" integer NOT NULL DEFAULT 0, "tokens_cache_write" integer NOT NULL DEFAULT 0,
      "revert" text, "permission" text, "agent" text, "model" text, "time_created" integer,
      "time_updated" integer, "time_compacting" integer, "time_archived" integer,
      "last_checkpoint_message_id" text)`)
    const now = Date.now()
    db.insert(ProjectTable)
      .values({ id: PROJECT_ID, worktree: "/tmp", vcs: "git", sandboxes: [], time_created: now, time_updated: now } as any)
      .onConflictDoNothing()
      .run()
    const base = {
      project_id: PROJECT_ID,
      directory: "/tmp",
      version: "1",
      time_created: now,
      time_updated: now,
    }
    const insert = (id: string, parent: string | null, cost: number) =>
      db
        .insert(SessionTable)
        .values({ ...base, id, slug: id, title: id, parent_id: parent, cost } as any)
        .onConflictDoNothing()
        .run()
    insert(CHILD, null, 0.1234)
    insert(GRANDCHILD, CHILD, 0.5)
    // A sibling under a different root must not leak into the child's tree sum.
    insert(SIBLING, null, 9)
  })
})

const base = {
  supervisorID: "general-cost",
  description: "cache sweep",
  sessionID: CHILD,
}

const render = (status: "completed" | "failed" | "cancelled", extra = {}) =>
  Effect.runPromise(spawnNotificationContent({ ...base, status, extra }))

describe("spawn terminal notification cost", () => {
  test("failed carries the child session-tree cost", async () => {
    const text = await render("failed", { error: "Budget exhausted: this session tree has used $0.6234 of its $1.00 limit." })
    expect(text).toContain("failed.")
    expect(text).toContain("Cost: $0.6234")
    // Tree-scoped: the unrelated sibling (9) is excluded.
    expect(text).not.toContain("Cost: $9")
  })

  test("completed carries the child session-tree cost", async () => {
    const text = await render("completed", { result: "done" })
    expect(text).toContain("Cost: $0.6234")
  })

  test("cancelled carries no cost line", async () => {
    const text = await render("cancelled")
    expect(text).not.toContain("Cost:")
  })
})
