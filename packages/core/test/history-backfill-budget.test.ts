import { describe, expect, test } from "bun:test"
import { Database as Raw } from "bun:sqlite"
import fs from "fs"
import path from "path"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "history-backfill-budget")
fs.mkdirSync(dir, { recursive: true })

describe("history backfill budget", () => {
  test("stops scanning once the time budget is spent", async () => {
    const file = path.join(dir, `budget-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    const proc = Bun.spawn(
      [process.execPath, "run", path.join(import.meta.dir, "fixture", "history-backfill-budget-child.ts")],
      {
        cwd: path.join(import.meta.dir, ".."),
        env: { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code !== 0) throw new Error(`child exited ${code}: ${stderr}`)

    const result = JSON.parse(stdout.trim().split("\n").at(-1)!)
    const check = new Raw(file)
    const indexed = (check.prepare("SELECT count(*) AS n FROM history_fts").get() as { n: number }).n
    check.close()
    expect(result.indexed).toBe(indexed)
    expect(indexed).toBeLessThan(5000)
  })
})
