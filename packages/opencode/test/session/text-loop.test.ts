import { describe, expect, test } from "bun:test"
import { textLoopReminder } from "../../src/session/text-loop"

describe("textLoopReminder", () => {
  const loop = ["same text", "same text", "same text"]

  test("first detection is MILD", () => {
    const result = textLoopReminder(loop, 0)
    expect(result.stop).toBe(false)
    if (result.stop) throw new Error("expected a reminder")
    expect(result.text).toContain("LOOP DETECTED")
  })

  test("second detection is STRONG", () => {
    const result = textLoopReminder(loop, 1)
    expect(result.stop).toBe(false)
    if (result.stop) throw new Error("expected a reminder")
    expect(result.text).toContain("CRITICAL")
  })

  test("third detection stops", () => {
    expect(textLoopReminder(loop, 2)).toEqual({ stop: true })
  })

  test("no loop produces nothing", () => {
    expect(textLoopReminder(["a", "b", "c"], 0)).toEqual({ stop: false })
  })
})
