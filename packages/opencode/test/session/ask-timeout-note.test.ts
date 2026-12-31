import { describe, expect, test } from "bun:test"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import {
  askTimeoutNoteText,
  lastTypedAt,
  parseAskTimeout,
  recapTimeoutLine,
  timedOutSinceLastUser,
} from "../../src/session/ask-timeout-note"

describe("timed-out permission ask note", () => {
  test("parses the real TimeoutError message", () => {
    const err = new PermissionV1.TimeoutError({ seconds: 300, command: true })
    const parsed = parseAskTimeout("bash", err.message)
    expect(parsed).toEqual({ tool: "bash", seconds: 300, command: true })
    expect(askTimeoutNoteText(parsed!)).toBe("Permission for bash timed out after 5 min; the command was not run.")
    const tool = parseAskTimeout("edit", new PermissionV1.TimeoutError({ seconds: 45, command: false }).message)
    expect(askTimeoutNoteText(tool!)).toBe("Permission for edit timed out after 45 s; the tool call was not run.")
  })

  test("other errors are not timeouts", () => {
    expect(parseAskTimeout("bash", "The user rejected permission to use this specific tool call.")).toBeUndefined()
  })

  test("skip-all forced ask timeout is also recognised", () => {
    const err = new PermissionV1.CorrectedError({
      feedback:
        "No user response within 60s (auto-approve mode is on, user likely away). This destructive action was auto-rejected as a safety measure, NOT an explicit user denial.",
    })
    expect(parseAskTimeout("bash", err.message)).toEqual({ tool: "bash", seconds: 60, command: true })
  })

  test("recap names timeouts after the last typed message, not after cron or inbox prompts", () => {
    const timeout = (tool: string, end: number) => ({
      type: "tool",
      tool,
      state: {
        status: "error",
        error: new PermissionV1.TimeoutError({ seconds: 300, command: tool === "bash" }).message,
        time: { start: end - 1, end },
      },
    })
    const typed = (at: number) => ({ info: { role: "user", time: { created: at } }, parts: [{ type: "text", text: "do it" }] })
    const cron = (at: number) => ({
      info: { role: "user", time: { created: at } },
      parts: [{ type: "text", text: "scheduled", synthetic: true }],
    })
    const history = [
      { info: { role: "assistant", time: { created: 1 } }, parts: [timeout("webfetch", 5)] },
      typed(10),
      { info: { role: "assistant", time: { created: 11 } }, parts: [timeout("bash", 20), { type: "text", text: "hi" }] },
      cron(30),
      {
        info: { role: "assistant", time: { created: 31 } },
        parts: [
          timeout("bash", 40),
          timeout("edit", 41),
          { type: "text", text: "x", time: { start: 42 }, metadata: { permissionTimeout: { tool: "grep", seconds: 300, command: false, doomLoop: true } } },
        ],
      },
    ] as never
    expect(lastTypedAt(history)).toBe(10)
    const list = timedOutSinceLastUser(history)
    expect(list.map((t) => t.tool)).toEqual(["bash", "bash", "edit", "grep"])
    expect(recapTimeoutLine(list)).toBe(
      "While you were away 4 permission prompts timed out (bash, edit, grep); they were not run.",
    )
    expect(recapTimeoutLine(list.slice(0, 1))).toBe(
      "While you were away a permission prompt for bash timed out; it was not run.",
    )
    expect(recapTimeoutLine([])).toBe("")
  })
})
