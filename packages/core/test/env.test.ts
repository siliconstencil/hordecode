import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Env } from "@opencode-ai/core/env"
import { testEffect } from "./lib/effect"

const it = testEffect(Env.layer)

describe("Env", () => {
  it.effect("writes process.env on set and remove", () =>
    Effect.gen(function* () {
      const env = yield* Env.Service
      const key = "HORDECODE_ENV_TEST_KEY"
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* env.set(key, "value")
          expect(process.env[key]).toBe("value")
          expect(yield* env.get(key)).toBe("value")
          yield* env.remove(key)
          expect(process.env[key]).toBeUndefined()
          expect(yield* env.get(key)).toBeUndefined()
        }),
        Effect.sync(() => {
          delete process.env[key]
        }),
      )
    }),
  )
})
