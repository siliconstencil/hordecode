import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")

describe("DBX write capacity", () => {
  test(
    "12 concurrent writers commit without a BUSY failure",
    async () => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `capacity-${Date.now()}.db`)
      const total = await Effect.runPromise(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("CREATE TABLE IF NOT EXISTS dbx_cap (id integer primary key autoincrement, writer integer)")
          yield* Effect.forEach(
            Array.from({ length: 12 }, (_, writer) => writer),
            (writer) =>
              Effect.forEach(
                Array.from({ length: 20 }, () => undefined),
                () => db.run(`INSERT INTO dbx_cap (writer) VALUES (${writer})`),
                { discard: true, concurrency: 1 },
              ),
            { concurrency: "unbounded", discard: true },
          )
          const row = yield* db.get("SELECT COUNT(*) AS n FROM dbx_cap")
          return Number((row as any).n)
        }).pipe(Effect.provide(Database.layerFromPath(file))),
      )
      expect(total).toBe(240)
    },
    60000,
  )
})
