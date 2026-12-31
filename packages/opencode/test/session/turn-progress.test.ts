import { describe, expect, test } from "bun:test"
import { createTurnProgress } from "../../src/session/turn-progress"

let n = 0
const step = (...calls: [string, unknown, string][]) =>
  ({
    info: { id: `a${n++}`, role: "assistant" },
    parts: calls.map(([tool, input, output]) => ({ type: "tool", tool, state: { status: "completed", input, output } })),
  }) as any

describe("turn progress", () => {
  test("new results never stop a long turn", () => {
    const guard = createTurnProgress(3)
    for (let i = 0; i < 500; i++)
      expect(guard.exhausted({ turnID: "u", message: step(["read", { i }, "same"]) })).toBe(false)
  })

  test("a poll whose output changes is progress", () => {
    const guard = createTurnProgress(3)
    for (let i = 0; i < 20; i++)
      expect(guard.exhausted({ turnID: "u", message: step(["bash", { command: "tail log" }, `line ${i}`]) })).toBe(false)
  })

  test("two calls that alternate without a new result stop", () => {
    const guard = createTurnProgress(3)
    const a = () => step(["read", { f: "a" }, "A"])
    const b = () => step(["read", { f: "b" }, "B"])
    expect([a(), b(), a(), b(), a()].map((message) => guard.exhausted({ turnID: "u", message }))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ])
  })

  test("a message counts once and a new prompt starts over", () => {
    const guard = createTurnProgress(2)
    const empty = step()
    expect(guard.exhausted({ turnID: "u", message: empty })).toBe(false)
    expect(guard.exhausted({ turnID: "u", message: empty })).toBe(false)
    expect(guard.exhausted({ turnID: "u", message: step() })).toBe(true)
    expect(guard.exhausted({ turnID: "v", message: undefined })).toBe(false)
  })
})
