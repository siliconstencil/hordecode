import { describe, expect, test } from "bun:test"
import { interruptedByExit } from "../../src/routes/session/recover"

const exited = { role: "assistant", error: { name: "MessageAbortedError", data: { message: "interrupted (process exited)" } } }

describe("interruptedByExit", () => {
  test("a turn cut off by a process exit is recoverable", () => {
    expect(interruptedByExit([{ role: "user" }, exited])).toBe(true)
    const stopped = { role: "assistant", error: { name: "MessageAbortedError", data: { message: "interrupted (Hordecode stopped)" } } }
    expect(interruptedByExit([stopped])).toBe(true)
  })
  test("a user's own stop, a later message or a finished turn is not", () => {
    expect(interruptedByExit([{ role: "assistant", error: { name: "MessageAbortedError", data: { message: "Aborted" } } }])).toBe(false)
    expect(interruptedByExit([exited, { role: "user" }])).toBe(false)
    expect(interruptedByExit([{ role: "assistant" }])).toBe(false)
    expect(interruptedByExit([])).toBe(false)
  })
})

import { recoverText, RECOVER_TEXT } from "../../src/routes/session/recover"

describe("recoverText", () => {
  test("names a cut-off tool call and asks to verify it", () => {
    const text = recoverText([
      { type: "tool", tool: "bash", state: { status: "error", input: { command: "sleep 30; seq 51 100 >> count.txt" } } },
      { type: "tool", tool: "read", state: { status: "completed", input: { filePath: "a" } } },
    ])
    expect(text).toContain("bash: sleep 30; seq 51 100 >> count.txt")
    expect(text).not.toContain("read: a")
    expect(text).toContain("Verify their effect")
  })
  test("without cut-off tools it is the plain prompt", () => {
    expect(recoverText([{ type: "text" }])).toBe(RECOVER_TEXT)
  })
})
