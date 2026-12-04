import { describe, expect, test } from "bun:test"
import { detectStreak, streakKey } from "../../src/session/loop-streak"

const reasoning = (text: string) => [{ type: "reasoning", text }] as any
const tool = (name: string, input: unknown) => [{ type: "tool", tool: name, state: { input } }] as any

describe("loop-streak", () => {
  test("keys on normalized reasoning first", () => {
    const a = streakKey(reasoning("Let me  check the FILE"))
    const b = streakKey(reasoning("let me check the file"))
    expect(a).toBe(b)
    expect(a.startsWith("reason:")).toBe(true)
  })

  test("detects three identical trailing reasoning steps", () => {
    const entries = [
      { id: "1", key: streakKey(reasoning("same")) },
      { id: "2", key: streakKey(reasoning("same")) },
      { id: "3", key: streakKey(reasoning("same")) },
    ]
    expect(detectStreak(entries)?.length).toBe(3)
  })

  test("does not detect a changed reasoning step", () => {
    const entries = [
      { id: "1", key: streakKey(reasoning("same")) },
      { id: "2", key: streakKey(reasoning("same")) },
      { id: "3", key: streakKey(reasoning("different")) },
    ]
    expect(detectStreak(entries)).toBeUndefined()
  })

  test("falls back to the exact tool signature for thinking-less steps", () => {
    const entries = [
      { id: "1", key: streakKey(tool("read", { path: "a" })) },
      { id: "2", key: streakKey(tool("read", { path: "a" })) },
      { id: "3", key: streakKey(tool("read", { path: "a" })) },
    ]
    expect(detectStreak(entries)?.key.startsWith("tool:")).toBe(true)
  })

  test("does not detect a step with no key", () => {
    const entries = [
      { id: "1", key: "" },
      { id: "2", key: "" },
      { id: "3", key: "" },
    ]
    expect(detectStreak(entries)).toBeUndefined()
  })
})
