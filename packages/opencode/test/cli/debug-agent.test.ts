import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { cliIt } from "../lib/cli-process"

describe("debug agent", () => {
  cliIt.live("reports the runtime-enforced tool availability", ({ opencode }) =>
    Effect.gen(function* () {
      const plan = yield* opencode.spawn(["debug", "agent", "plan"])
      opencode.expectExit(plan, 0, "debug agent plan")
      const planJson = JSON.parse(plan.stdout)
      expect(planJson.tools.edit).toBe(false)
      expect(planJson.tools.bash).toBe(true)

      const writer = yield* opencode.spawn(["debug", "agent", "checkpoint-writer"])
      opencode.expectExit(writer, 0, "debug agent checkpoint-writer")
      const writerJson = JSON.parse(writer.stdout)
      expect(writerJson.tools.bash).toBe(false)
      expect(writerJson.tools.read).toBe(true)
    }),
  )
})
