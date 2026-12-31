import { describe, expect, test } from "bun:test"
import { loadDescendantRows } from "../../src/context/descendant-rows"

// Reopen loaded only visible direct children, so a hidden writer and nested
// subagents were missing from the sidebar cost while the cap counted them.
describe("loadDescendantRows", () => {
  const tree: Record<string, { id: string }[]> = {
    R: [{ id: "writer" }, { id: "P" }],
    P: [{ id: "G1" }, { id: "G2" }],
    G1: [{ id: "R" }],
  }
  const childrenOf = async (id: string) => tree[id] ?? []

  test("walks every level and includes hidden rows", async () => {
    const rows = await loadDescendantRows("R", childrenOf)
    expect(rows.map((r) => r.id).toSorted()).toEqual(["G1", "G2", "P", "writer"])
  })

  test("stops at the limit and survives a failing lookup", async () => {
    expect(await loadDescendantRows("R", childrenOf, 2)).toHaveLength(2)
    const rows = await loadDescendantRows("R", async (id) => {
      if (id === "P") throw new Error("down")
      return tree[id] ?? []
    })
    expect(rows.map((r) => r.id).toSorted()).toEqual(["P", "writer"])
  })
})
