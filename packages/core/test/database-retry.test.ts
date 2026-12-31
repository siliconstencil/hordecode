import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")

function tempDb(name: string) {
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, `${name}-${Date.now()}.db`)
}

const run = <A, E>(effect: Effect.Effect<A, E, Database.Service>, file: string) =>
  Effect.runPromise(effect.pipe(Effect.provide(Database.layerFromPath(file))))

async function hold(file: string, ms: number) {
  const proc = Bun.spawn(
    [process.execPath, "run", path.join(import.meta.dir, "fixture", "dbx-hold.ts"), file, String(ms)],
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

describe("DBX statement retry", () => {
  const previous = process.env.NODE_ENV
  beforeAll(() => {
    process.env.NODE_ENV = "production"
  })
  afterAll(() => {
    process.env.NODE_ENV = previous
  })
  test(
    "recovers a 6.5 s external holder",
    async () => {
      const file = tempDb("hold")
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("CREATE TABLE IF NOT EXISTS dbx_retry (id text)")
        }),
        file,
      )
      const holder = await hold(file, 6500)
      const start = Date.now()
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("INSERT INTO dbx_retry VALUES ('a')")
        }),
        file,
      ).finally(() => holder.kill())
      expect(Date.now() - start).toBeGreaterThan(6000)
    },
    60000,
  )

  test(
    "recovers a 35 s external holder",
    async () => {
      const file = tempDb("hold35")
      await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("CREATE TABLE IF NOT EXISTS dbx_retry35 (id text)")
        }),
        file,
      )
      const holder = await hold(file, 35000)
      const start = Date.now()
      try {
        await run(
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            yield* db.run("INSERT INTO dbx_retry35 VALUES ('a')")
          }),
          file,
        )
        expect(Date.now() - start).toBeGreaterThan(34000)
      } finally {
        holder.kill()
      }
      const rows = await run(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          return yield* db.get("SELECT COUNT(*) AS n FROM dbx_retry35")
        }),
        file,
      )
      expect(Number((rows as any).n)).toBe(1)
    },
    60000,
  )

  test("does not retry a constraint error", async () => {
    const file = tempDb("constraint")
    const error = await run(
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* db.run("CREATE TABLE IF NOT EXISTS dbx_uniq (id text primary key)")
        yield* db.run("INSERT INTO dbx_uniq VALUES ('a')")
        yield* db.run("INSERT INTO dbx_uniq VALUES ('a')")
      }),
      file,
    ).then(
      () => undefined,
      (e) => e,
    )
    expect(error).toBeDefined()
    const rows = await run(
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        return yield* db.get("SELECT COUNT(*) AS n FROM dbx_uniq")
      }),
      file,
    )
    expect(Number((rows as any).n)).toBe(1)
  })
})
