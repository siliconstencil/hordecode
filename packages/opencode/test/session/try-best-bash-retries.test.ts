import { expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { TryBestMonitor } from "../../src/session/try-best-detector"

const failed = {
  type: "tool",
  tool: "bash",
  state: { status: "error", input: { command: "make" }, error: "exit 2" },
} as unknown as SessionV1.ToolPart

const runs = (detector: TryBestMonitor, times: number) =>
  Array.from({ length: times }, () => detector.consume(failed)?.reason)

test("three failed runs of one command are reported by default", () => {
  expect(runs(new TryBestMonitor(), 3)).toEqual([undefined, undefined, "bash_retry"])
})

test("experimental.try_best.bash_retries changes the number", () => {
  expect(runs(new TryBestMonitor({ bash_retries: 5 }), 5)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    "bash_retry",
  ])
})
