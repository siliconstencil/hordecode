import { describe, expect, test } from "bun:test"
import { Database as Raw } from "bun:sqlite"
import fs from "fs"
import path from "path"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "history-backfill-mapping")
fs.mkdirSync(dir, { recursive: true })

describe("history backfill mapping", () => {
  test("writes session_id, project_id, kind, and body from the part row", async () => {
    const file = path.join(dir, `mapping-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    const proc = Bun.spawn(
      [process.execPath, "run", path.join(import.meta.dir, "fixture", "history-backfill-mapping-child.ts")],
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
    // A part that can never be indexed is not read out of the database, or every start reads all of them again.
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({ indexed: 1, parsed: 0 })

    const check = new Raw(file)
    const row = check
      .prepare("SELECT part_id, session_id, message_id, project_id, kind, tool_name, body, time_created FROM history_fts")
      .get()
    check.close()
    expect(row).toEqual({
      part_id: "prt_map",
      session_id: "ses_map",
      message_id: "msg_map",
      project_id: "prj_map",
      kind: "user_text",
      tool_name: null,
      body: "mapped backfill body",
      time_created: 123,
    })
  })
})
