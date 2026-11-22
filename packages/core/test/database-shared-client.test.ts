import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"

describe("DBX transaction isolation and writer gate", () => {
  test("legacy writes survive an unrelated failed Effect transaction", async () => {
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
    expect(result.rowsA).toContain("legacy-a")
    expect(result.rowsA).not.toContain("tx-a")
    expect(result.legacyTx).toBe("ok")
    expect(result.rowsB).toEqual(expect.arrayContaining(["tx-b", "legacy-b"]))
    expect(result.gatedElapsed).toBeLessThan(2000)
  }, 60000)
})
