import { describe, expect, test } from "bun:test"
import { Database as BunDatabase } from "bun:sqlite"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"

const root = path.join(process.env.TMPDIR ?? process.cwd(), "dbf")

function scratch(name: string) {
  fs.mkdirSync(root, { recursive: true })
  return path.join(root, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
}

async function prepare(file: string) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db.run("CREATE TABLE IF NOT EXISTS dbf_tx (role text)")
    }).pipe(Effect.provide(Database.layerFromPath(file))),
  )
}

function start(input: { file: string; role: string; sessions: number; parts: number; tx: number; spawn?: boolean }) {
  return Bun.spawn(
    [
      process.execPath,
      "run",
      path.join(import.meta.dir, "fixture", "dbf-multiprocess.ts"),
      input.file,
      input.role,
      String(input.sessions),
      String(input.parts),
      String(input.tx),
      input.spawn ? "spawn" : "none",
    ],
    {
      cwd: path.join(import.meta.dir, ".."),
      env: {
        ...process.env,
        NODE_ENV: "production",
        OPENCODE_DB: input.file,
        HORDECODE_DB: input.file,
        DBF_DIRECTORY: root,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
}

async function finish(proc: ReturnType<typeof Bun.spawn>) {
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ])
  return { out, err, code }
}

function busy(text: string) {
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(text)
}

function counts(file: string) {
  const raw = new BunDatabase(file, { readonly: true })
  try {
    const n = (table: string) => Number((raw.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n)
    return { session: n("session"), message: n("message"), part: n("part"), tx: n("dbf_tx") }
  } finally {
    raw.close()
  }
}

describe("DBF two-process writes on one data home", () => {
  test(
    "T1: concurrent turn-shaped writes plus a long transaction lose no rows and raise no BUSY",
    async () => {
      const file = scratch("t1")
      await prepare(file)
      const a = start({ file, role: "a", sessions: 5, parts: 10, tx: 1500 })
      await Bun.sleep(300)
      const b = start({ file, role: "b", sessions: 5, parts: 10, tx: 0 })
      const [ra, rb] = await Promise.all([finish(a), finish(b)])
      expect(ra.code).toBe(0)
      expect(rb.code).toBe(0)
      expect(busy(ra.err)).toBe(false)
      expect(busy(rb.err)).toBe(false)
      const parsed = JSON.parse(ra.out.trim().split("\n").at(-1)!)
      expect(parsed.maxWait).toBeGreaterThanOrEqual(1_000)
      expect(counts(file)).toEqual({ session: 10, message: 10, part: 100, tx: 1 })
    },
    60_000,
  )

  test(
    "T2: a spawn write lands while another process runs a long transaction with turn writes",
    async () => {
      const file = scratch("t2")
      await prepare(file)
      const turn = start({ file, role: "turn", sessions: 2, parts: 10, tx: 1500 })
      await Bun.sleep(300)
      const spawn = start({ file, role: "spawner", sessions: 0, parts: 0, tx: 0, spawn: true })
      const [rt, rs] = await Promise.all([finish(turn), finish(spawn)])
      expect(rt.code).toBe(0)
      expect(rs.code).toBe(0)
      expect(busy(rt.err)).toBe(false)
      expect(busy(rs.err)).toBe(false)
      const parsed = JSON.parse(rt.out.trim().split("\n").at(-1)!)
      expect(parsed.maxWait).toBeGreaterThanOrEqual(1_000)
      expect(counts(file)).toEqual({ session: 3, message: 2, part: 20, tx: 1 })

      const raw = new BunDatabase(file, { readonly: true })
      try {
        const row = raw
          .query("SELECT session_id, length(inherited_messages) AS len FROM supervisor_fork_context WHERE supervisor_id = 'dbf-spawn-spawner'")
          .get() as { session_id: string; len: number } | null
        expect(row?.session_id).toMatch(/^ses_/)
        expect(row?.len).toBeGreaterThanOrEqual(512 * 1024)
        const session = raw.query("SELECT COUNT(*) AS n FROM session WHERE id = ?").get(row!.session_id) as { n: number }
        expect(session.n).toBe(1)
      } finally {
        raw.close()
      }
    },
    60_000,
  )
})
