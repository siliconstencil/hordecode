import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"
import { enter, exit, waitIdle } from "@opencode-ai/core/database/writer-gate"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx")

describe("DBX writer gate", () => {
  test("a woken waiter re-checks active when a second transaction starts before it writes", async () => {
    const done: string[] = []
    try {
      enter()
      const w1 = Effect.runPromise(waitIdle("w1")).then(() => void done.push("w1"))
      const w2 = Effect.runPromise(waitIdle("w2")).then(() => void done.push("w2"))
      await new Promise((resolve) => setTimeout(resolve, 20))
      exit()
      enter()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(done).toEqual([])
      exit()
      await Promise.all([w1, w2])
      expect(done.sort()).toEqual(["w1", "w2"])
    } finally {
      exit()
    }
  })
})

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
