// The main loop (packages/opencode/src/session/prompt.ts) resolves its step
// budget through the shared helper in packages/core/src/session/step-budget.ts:
// spawn steps > agent steps > global steps > fallback. The helper itself is
// covered by core/test/session/step-budget.test.ts; this suite pins the main
// loop's no-default-cap fallback and the app config service exposure of the
// global `steps` key.

import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import path from "path"
import { Config } from "@/config/config"
import { resolveStepLimit } from "@opencode-ai/core/session/step-budget"
import { it, useServerConfig } from "../supervisor/supervisor-test-harness"

const mainSource = await Bun.file(path.join(import.meta.dir, "../../src/session/prompt.ts")).text()

describe("main loop step limit", () => {
  test("the shared helper resolves the spawn budget over every other limit", () => {
    expect(resolveStepLimit({ spawn: 9, agent: 5, global: 3, fallback: 100 })).toBe(9)
  })

  test("the shared helper resolves the agent limit over the global one", () => {
    expect(resolveStepLimit({ agent: 5, global: 3, fallback: 100 })).toBe(5)
  })

  test("the shared helper resolves the global limit over the fallback", () => {
    expect(resolveStepLimit({ global: 3, fallback: 100 })).toBe(3)
  })

  test("the main loop falls back to Infinity (no default cap)", () => {
    expect(resolveStepLimit({ fallback: Infinity })).toBe(Infinity)
    expect(mainSource).toMatch(/fallback:\s*Infinity/)
  })

  it.instance(
    "the app config service exposes the global step limit to the main loop",
    () =>
      Effect.gen(function* () {
        yield* useServerConfig({ steps: 3 })
        const config = yield* Config.Service
        expect((yield* config.get()).steps, "a user set global `steps` must be readable at runtime").toBe(3)
      }),
    20_000,
  )
})
