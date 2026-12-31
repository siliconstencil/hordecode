import { describe, expect, it } from "bun:test"
import { memoryWriterCost, subagentSpend, tokenTotal, treeSpend } from "../../src/session/spend"

const tokens = { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }

describe("memoryWriterCost", () => {
  it("sums the cost of checkpoint-writer children only", () => {
    expect(
      memoryWriterCost([
        { agent: "checkpoint-writer", cost: 0.01 },
        { agent: "checkpoint-writer", cost: 0.02 },
        { agent: "general", cost: 5 },
        { cost: 1 },
      ]),
    ).toBeCloseTo(0.03, 10)
  })

  it("treats a missing cost as 0", () => {
    expect(memoryWriterCost([{ agent: "checkpoint-writer" }])).toBe(0)
  })
})

describe("tokenTotal", () => {
  it("sums every token bucket", () => {
    expect(tokenTotal(tokens)).toBe(15)
  })

  it("treats missing tokens as 0", () => {
    expect(tokenTotal(undefined)).toBe(0)
  })
})

describe("subagentSpend", () => {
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

  it("sums direct and nested descendant spend", () => {
    const spend = subagentSpend("root", childrenOf)
    expect(spend.cost).toBeCloseTo(0.6, 10)
    expect(spend.tokens).toBe(45)
  })

  it("ignores a cycle instead of looping forever", () => {
    const cyclic: Record<string, Array<{ id: string; cost?: number }>> = {
      x: [{ id: "y", cost: 1 }],
      y: [{ id: "x", cost: 2 }],
    }
    expect(subagentSpend("x", (id) => cyclic[id] ?? []).cost).toBe(1)
  })
})

describe("treeSpend", () => {
  const rows = [
    { id: "root", cost: 0.5, tokens },
    { id: "a", parentID: "root", cost: 0.1, tokens },
    { id: "a1", parentID: "a", cost: 0.2, tokens },
    { id: "other", cost: 9 },
  ]

  it("adds the root's own row to every descendant", () => {
    expect(treeSpend("root", rows)).toEqual({ cost: 0.8, tokens: 45 })
  })

  it("equals the root row plus descendant-only spend", () => {
    const byParent = new Map<string, Array<(typeof rows)[number]>>()
    for (const row of rows) {
      if (!row.parentID) continue
      byParent.set(row.parentID, [...(byParent.get(row.parentID) ?? []), row])
    }
    const descendants = subagentSpend("root", (id) => byParent.get(id) ?? [])
    expect(treeSpend("root", rows).cost).toBeCloseTo(0.5 + descendants.cost, 10)
    expect(treeSpend("root", rows).tokens).toBe(15 + descendants.tokens)
  })
})
