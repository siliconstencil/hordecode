import { afterEach, beforeEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

// With HORDECODE_AUTH_CONTENT set to an empty store no opencode-go key exists, so the route answers without any
// outgoing request; the endpoint itself is only ever reached through the mocked client in test/usage/go.test.ts.
const it = testEffect(httpApiLayer)
const previous = process.env.HORDECODE_AUTH_CONTENT

beforeEach(() => {
  process.env.HORDECODE_AUTH_CONTENT = "{}"
})

afterEach(async () => {
  if (previous === undefined) delete process.env.HORDECODE_AUTH_CONTENT
  else process.env.HORDECODE_AUTH_CONTENT = previous
  await disposeAllInstances()
})

describe("GET /hordecode/usage/go", () => {
  it.instance("answers null when no opencode-go key is configured", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const response = yield* requestInDirectory("/hordecode/usage/go", test.directory)
      expect(response.status).toBe(200)
      expect(yield* response.json).toBeNull()
    }),
  )
})
