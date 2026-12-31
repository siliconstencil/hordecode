// Hordecode: the sidebar and Activity "Spent" must show what the session really
// cost, including the checkpoint writer's child sessions, without adding that
// spend to the main session row (r6 A3). The writer child carries the
// checkpoint-writer agent marker set when its turn runs (session.agent), so the
// aggregation keys on that marker and never on the child's title.
import { describe, expect, it } from "bun:test"
import { memoryWriterCost, subagentSpend, tokenTotal } from "../../src/util/session-spend"

describe("memoryWriterCost", () => {
  it("sums the cost of checkpoint-writer children only", () => {
    const children = [
      { agent: "checkpoint-writer", cost: 0.01 },
      { agent: "checkpoint-writer", cost: 0.02 },
      { agent: "general", cost: 5 },
      { cost: 1 },
    ]
    expect(memoryWriterCost(children)).toBeCloseTo(0.03, 10)
  })

  it("returns 0 when the session has no writer child", () => {
    expect(memoryWriterCost([{ agent: "general", cost: 5 }])).toBe(0)
    expect(memoryWriterCost([])).toBe(0)
  })

  it("treats a missing cost as 0", () => {
    expect(memoryWriterCost([{ agent: "checkpoint-writer" }])).toBe(0)
  })
})

describe("tokenTotal", () => {
  it("sums every token bucket", () => {
    expect(tokenTotal({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } })).toBe(15)
  })

  it("treats missing tokens as 0", () => {
    expect(tokenTotal(undefined)).toBe(0)
  })
})

describe("subagentSpend", () => {
  const tokens = { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }
  const tree: Record<string, Array<{ id: string; cost?: number; tokens?: typeof tokens }>> = {
    root: [
      { id: "a", cost: 0.1, tokens },
      { id: "b", cost: 0.2, tokens },
    ],
    a: [{ id: "a1", cost: 0.3, tokens }],
    b: [],
    a1: [],
  }
  const childrenOf = (id: string) => tree[id] ?? []

  it("sums direct and nested descendant cost", () => {
    expect(subagentSpend("root", childrenOf).cost).toBeCloseTo(0.6, 10)
  })

  it("sums direct and nested descendant tokens", () => {
    expect(subagentSpend("root", childrenOf).tokens).toBe(45)
  })

  it("returns zero for a session without children", () => {
    expect(subagentSpend("b", childrenOf)).toEqual({ cost: 0, tokens: 0 })
  })

  it("ignores a cycle instead of looping forever", () => {
    const cyclic: Record<string, Array<{ id: string; cost?: number }>> = {
      x: [{ id: "y", cost: 1 }],
      y: [{ id: "x", cost: 2 }],
    }
    expect(subagentSpend("x", (id) => cyclic[id] ?? []).cost).toBe(1)
  })
})
