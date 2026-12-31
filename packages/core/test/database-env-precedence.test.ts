import { describe, expect, test } from "bun:test"
import path from "path"

// The Effect database (database.ts) and the storage layer (storage/db.ts) must resolve
// the same file. Both env names set to different files used to split them.
function paths(env: Record<string, string>) {
  const result = Bun.spawnSync(
    [process.execPath, "run", path.join(import.meta.dir, "fixture", "db-env-paths.ts")],
    {
      cwd: path.join(import.meta.dir, ".."),
      env: { ...process.env, OPENCODE_DB: "", HORDECODE_DB: "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  expect(result.exitCode).toBe(0)
  const lines = result.stdout.toString().trim().split("\n")
  return JSON.parse(lines[lines.length - 1]) as { database: string; storage: string }
}

describe("database path env precedence", () => {
  test("HORDECODE_DB wins over OPENCODE_DB in both layers", () => {
    const out = paths({ HORDECODE_DB: "/hc/a.db", OPENCODE_DB: "/oc/b.db" })
    expect(out.storage).toBe("/hc/a.db")
    expect(out.database).toBe("/hc/a.db")
  })

  test("OPENCODE_DB alone is honored by both layers", () => {
    const out = paths({ OPENCODE_DB: "/oc/b.db" })
    expect(out.storage).toBe("/oc/b.db")
    expect(out.database).toBe("/oc/b.db")
  })
})
