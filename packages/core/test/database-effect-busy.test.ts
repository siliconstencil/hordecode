import { describe, expect, test } from "bun:test"
import { Database as Raw } from "bun:sqlite"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")

const run = <A, E>(effect: Effect.Effect<A, E, Database.Service>, file: string) =>
  Effect.runPromise(effect.pipe(Effect.provide(Database.layerFromPath(file))))

async function hold(file: string, ms: number) {
  const proc = Bun.spawn(
    [process.execPath, "run", path.join(import.meta.dir, "fixture", "effect-busy-hold.ts"), file, String(ms)],
    { cwd: path.join(import.meta.dir, ".."), env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
  )
  const reader = proc.stdout.getReader()
  const decoder = new TextDecoder()
  let seen = ""
  while (!seen.includes("held")) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`holder exited: ${await new Response(proc.stderr).text()}`)
    seen += decoder.decode(chunk.value)
  }
  return proc
}

describe("Effect transaction lock recovery", () => {
  test(
    "a read-then-write transaction survives an external writer",
    async () => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `effect-busy-${Date.now()}.db`)
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("SELECT 1")
        }),
        file,
      )
      const raw = new Raw(file)
      raw.run("PRAGMA busy_timeout = 5000")
      raw.run("INSERT INTO project(id, worktree, time_created, time_updated, sandboxes) VALUES ('prj','/w',1,1,'[]')")
      raw.run(
        "INSERT INTO session(id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses','prj','s','/w','t','1',1,1)",
      )
      raw.run("INSERT INTO message(id, session_id, time_created, time_updated, data) VALUES ('msg','ses',1,1,'{}')")
      raw.run("PRAGMA wal_checkpoint(TRUNCATE)")
      raw.close()

      const holder = await hold(file, 6500)
      const start = Date.now()
      try {
        const row = await run(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            return yield* db.transaction((tx) =>
              Effect.gen(function* () {
                const current = yield* tx.get("SELECT cost FROM session WHERE id = 'ses'")
                yield* tx.run(
                  "INSERT INTO part(id, message_id, session_id, time_created, time_updated, data) VALUES ('p1','msg','ses',2,2,'{}')",
                )
                yield* tx.run("UPDATE session SET cost = cost + 1 WHERE id = 'ses'")
                return current
              }),
            )
          }),
          file,
        )
        expect(row).toBeDefined()
        expect(Date.now() - start).toBeGreaterThan(5000)
      } finally {
        holder.kill()
      }

      const part = await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          return yield* db.get("SELECT id FROM part WHERE id = 'p1'")
        }),
        file,
      )
      expect((part as any)?.id).toBe("p1")
    },
    60000,
  )

  test(
    "a read-then-write transaction survives a 35 s external writer",
    async () => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `effect-busy-long-${Date.now()}.db`)
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("SELECT 1")
        }),
        file,
      )
      const raw = new Raw(file)
      raw.run("PRAGMA busy_timeout = 5000")
      raw.run("INSERT INTO project(id, worktree, time_created, time_updated, sandboxes) VALUES ('prj','/w',1,1,'[]')")
      raw.run(
        "INSERT INTO session(id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses','prj','s','/w','t','1',1,1)",
      )
      raw.run("INSERT INTO message(id, session_id, time_created, time_updated, data) VALUES ('msg','ses',1,1,'{}')")
      raw.run("PRAGMA wal_checkpoint(TRUNCATE)")
      raw.close()

      const holder = await hold(file, 35000)
      const start = Date.now()
      try {
        const row = await run(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            return yield* db.transaction((tx) =>
              Effect.gen(function* () {
                const current = yield* tx.get("SELECT cost FROM session WHERE id = 'ses'")
                yield* tx.run(
                  "INSERT INTO part(id, message_id, session_id, time_created, time_updated, data) VALUES ('p2','msg','ses',2,2,'{}')",
                )
                yield* tx.run("UPDATE session SET cost = cost + 1 WHERE id = 'ses'")
                return current
              }),
            )
          }),
          file,
        )
        expect(row).toBeDefined()
        expect(Date.now() - start).toBeGreaterThan(30000)
      } finally {
        holder.kill()
      }

      const part = await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          return yield* db.get("SELECT id FROM part WHERE id = 'p2'")
        }),
        file,
      )
      expect((part as any)?.id).toBe("p2")
    },
    60000,
  )

  // Root cause. The Effect connection
  // busy wait ran with busy_timeout=5000 on the single Bun JS thread; 100 ms keeps
  // timer and signal work alive while retries yield through Effect.sleep.
  test(
    "an external writer does not stall the JS event loop",
    async () => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `effect-busy-ticks-${Date.now()}.db`)
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("CREATE TABLE IF NOT EXISTS dbx_ticks (id integer)")
        }),
        file,
      )
      const holder = await hold(file, 6500)
      const ticks: number[] = []
      const timer = setInterval(() => ticks.push(Date.now()), 50)
      try {
        await run(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            yield* db.run("INSERT INTO dbx_ticks VALUES (1)")
          }),
          file,
        )
      } finally {
        clearInterval(timer)
        holder.kill()
      }
      const gaps = ticks.slice(1).map((tick, index) => tick - ticks[index])
      expect(ticks.length).toBeGreaterThan(20)
      expect(Math.max(...gaps)).toBeLessThan(1000)
      const rows = await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          return yield* db.get("SELECT COUNT(*) AS n FROM dbx_ticks")
        }),
        file,
      )
      expect(Number((rows as any).n)).toBe(1)
    },
    20000,
  )
})
