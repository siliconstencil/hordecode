import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"
import { waitIdle } from "@opencode-ai/core/database/writer-gate"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")

describe("DBX writer gate deadline", () => {
  test(
    "a gated wait reached inside an open transaction returns within the 10 s deadline",
    async () => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `gate-deadline-${Date.now()}.db`)
      const elapsed = await Effect.runPromise(
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          return yield* db.transaction(() =>
            Effect.gen(function* () {
              const start = performance.now()
              yield* waitIdle("test.inside-transaction")
              return performance.now() - start
            }),
          )
        }).pipe(Effect.provide(Database.layerFromPath(file))),
      )
      expect(elapsed).toBeGreaterThanOrEqual(9_000)
      expect(elapsed).toBeLessThan(11_000)
    },
    20_000,
  )
})
