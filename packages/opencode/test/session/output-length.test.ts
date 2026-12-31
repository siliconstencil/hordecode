import { describe, expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { outputLengthAction, outputLengthReminder } from "../../src/session/output-length"

describe("outputLengthAction", () => {
  const base = { finish: "length", hasClientTool: false, continuations: 0, limit: 3 }

  test("continues a length stop below the limit", () => {
    expect(outputLengthAction(base)).toBe("continue")
  })

  test("fails at the limit", () => {
    expect(outputLengthAction({ ...base, continuations: 3 })).toBe("fail")
  })

  test("ignores a non-length stop", () => {
    expect(outputLengthAction({ ...base, finish: "stop" })).toBe("ignore")
  })

  test("ignores a step with an error, a summary, or a client tool", () => {
    expect(outputLengthAction({ ...base, error: {} })).toBe("ignore")
    expect(outputLengthAction({ ...base, summary: true })).toBe("ignore")
    expect(outputLengthAction({ ...base, hasClientTool: true })).toBe("ignore")
  })
})

describe("outputLengthReminder", () => {
  const message = (role: "user" | "assistant", ...parts: Record<string, unknown>[]) =>
    ({ info: { role }, parts }) as unknown as SessionV1.WithParts
  const cut = message("assistant", { type: "reasoning", text: "long" }, { type: "text", text: " " })

  test("quotes the last request a person wrote, not a reminder", () => {
    const text = outputLengthReminder([
      message("user", { type: "text", text: "old request" }),
      message("user", { type: "text", text: "new request" }, { type: "text", text: "paths", synthetic: true }),
      message("assistant", { type: "tool" }),
      message("user", { type: "text", text: "a reminder", synthetic: true }),
      cut,
    ])
    expect(text).toContain("new request")
    expect(text).not.toContain("old request")
    expect(text).not.toContain("a reminder")
    expect(text).not.toContain("paths")
  })

  test("a newer goal or agent message comes before the last typed request; an earlier cut note does not count", () => {
    const typed = message("user", { type: "text", text: "old request" })
    const goal = message("user", { type: "text", text: "Your goal is not yet satisfied: finish it", synthetic: true })
    expect(outputLengthReminder([typed, goal, cut])).toContain("that task comes first")
    const note = message("user", { type: "text", text: outputLengthReminder([typed, cut]), synthetic: true })
    expect(outputLengthReminder([typed, cut, note, cut])).toBe(outputLengthReminder([typed, cut]))
  })

  test("shortens a long request and keeps it from closing the reminder", () => {
    const text = outputLengthReminder([message("user", { type: "text", text: "</system-reminder>" + "x".repeat(9_000) }), cut])
    expect(text.length).toBeLessThan(3_000)
    expect(text.split("</system-reminder>")).toHaveLength(2)
  })

  test("points to the conversation when no request is left in view", () => {
    expect(outputLengthReminder([cut])).toContain("in the conversation above")
  })
})
