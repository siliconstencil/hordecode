import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "history-migration-retry")
fs.mkdirSync(dir, { recursive: true })

describe("history index migration retry bound", () => {
  test("retries stop and record a terminal failed phase", async () => {
    const file = path.join(dir, `retry-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    const proc = Bun.spawn(
      [process.execPath, "run", path.join(import.meta.dir, "fixture", "history-migration-retry-child.ts")],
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
    expect(result.failed).toBe(true)
    expect(result.afterWait).toBe("failed")
    expect(result.afterRestart).toBe("failed")
  })
})
