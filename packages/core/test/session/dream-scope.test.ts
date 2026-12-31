import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import { Effect } from "effect"
import { buildDreamScope } from "../../src/session/dream-scope"

const seed = (id: string, directory: string, title = "work", time = Date.now()) => {
  Database.use((db) => {
    db.run(
      sql`INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')`,
    )
    db.run(
      sql`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (${id}, 'global', ${id}, ${directory}, ${title}, 'test', ${time}, ${time})`,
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

  it("excludes sessions older than the window", async () => {
    const now = Date.now()
    seed("ses_recent", "/work/a", "work", now - 1 * 24 * 60 * 60 * 1000)
    seed("ses_old", "/work/a", "work", now - 10 * 24 * 60 * 60 * 1000)
    const scope = await Effect.runPromise(
      buildDreamScope({ directory: "/work/a", projectID: "global" as never, windowDays: 7 }),
    )
    expect(scope.sessionIDs.map(String)).toEqual(["ses_recent"])
  })
})

// The Scope block carries the facts the dream/distill prompts ask for
// and no tool can supply. sections 2-3.
describe("buildDreamScope run facts", () => {
  // Core preload does not isolate the data dir: point the memory root at a temp dir.
  let original = ""
  beforeAll(async () => {
    const { Global } = await import("@opencode-ai/global")
    const fs = await import("fs/promises")
    const path = await import("path")
    const os = await import("os")
    original = Global.Path.memory
    ;(Global.Path as { memory: string }).memory = await fs.mkdtemp(path.join(os.tmpdir(), "dscope-mem-"))
  })
  afterAll(async () => {
    const { Global } = await import("@opencode-ai/global")
    ;(Global.Path as { memory: string }).memory = original
  })
  it("states run mode, memory root and the measured MEMORY.md health", async () => {
    seed("ses_h", "/work/h")
    const { memoryPath, projectMemoryKey } = await import("../../src/session/checkpoint-paths")
    const { Global } = await import("@opencode-ai/global")
    const file = memoryPath(projectMemoryKey({ projectID: "global" as never, directory: "/work/h" }))
    const fs = await import("fs/promises")
    const path = await import("path")
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, "# Project memory\n- a\n- b\n")
    const manual = await Effect.runPromise(
      buildDreamScope({ directory: "/work/h", projectID: "global" as never, mode: "manual" }),
    )
    expect(manual.block).toContain("Run mode: manual")
    expect(manual.block).toContain(`Memory root: ${Global.Path.memory}`)
    expect(manual.block).toContain("health (measured at run start): 3 lines, 25 bytes")
    const auto = await Effect.runPromise(
      buildDreamScope({ directory: "/work/h", projectID: "global" as never, mode: "auto" }),
    )
    expect(auto.block).toContain("Run mode: automatic")
  })

  it("lists the asset dirs, the database and the SQL scope lines", async () => {
    const scope = await Effect.runPromise(
      buildDreamScope({ directory: "/work/s", projectID: "global" as never, mode: "manual", assetDirs: ["/c/skills", "/c/command"] }),
    )
    expect(scope.block).toContain("Asset dirs (Glob and Read only inside these; any other path is refused): /c/skills, /c/command")
    // Bash is back (MiMo 0.1.12), so the SQL scope lines are inputs again.
    expect(scope.block).toContain("Session SQL: session.directory = '/work/s'")
    expect(scope.block).toContain("receiver_session_id")
    expect(scope.block).toContain("Database: ")
  })

  it("says absent when the project has no MEMORY.md", async () => {
    const scope = await Effect.runPromise(
      buildDreamScope({ directory: "/work/none", projectID: "global" as never, mode: "auto" }),
    )
    expect(scope.block).toContain("health (measured at run start): absent")
  })
})

describe("dream and distill prompts", () => {
  const read = async (name: string) =>
    (await import("fs/promises")).readFile(
      (await import("path")).resolve(import.meta.dir, `../../../agent/src/prompt/${name}.txt`),
      "utf-8",
    )
  it("name no input the runtime does not give", async () => {
    for (const name of ["dream", "distill"]) {
      const text = await read(name)
      expect(text).not.toContain("<DATA>")
      expect(text).not.toContain("This command is manual.")
      expect(text).toContain("Run mode")
      expect(text).toContain("Use bash to locate the database")
    }
    const distill = await read("distill")
    expect(distill).toContain("Asset dirs")
    const dream = await read("dream")
    expect(dream).toContain("under 200 lines and 10KB when possible")
  })
})
