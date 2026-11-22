import { describe, expect, test } from "bun:test"
import { $ } from "bun"
import fs from "fs"
import path from "path"

describe("DBX one native client per process", () => {
  test("a legacy write during a sleeping Effect transaction does not block", async () => {
    const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `wedge-${Date.now()}.db`)
    const proc = Bun.spawn(
      [process.execPath, "run", path.join(import.meta.dir, "fixture", "dbx-wedge.ts")],
      {
        cwd: path.join(import.meta.dir, ".."),
        env: { ...process.env, NODE_ENV: "production", OPENCODE_DB: file, HORDECODE_DB: file },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code !== 0) throw new Error(err)
    const result = JSON.parse(out.trim().split("\n").at(-1)!)
    expect(result.elapsed).toBeLessThan(100)
  }, 60000)
})
