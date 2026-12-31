import { describe, expect, test } from "bun:test"
import { mergeSessionWindows } from "../../src/context/session-window"

type S = { id: string; parentID?: string }

describe("session windows: roots and children load apart", () => {
  test("children never displace roots; only children of loaded roots are kept", () => {
    const roots: S[] = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}` }))
    // A subagent-heavy day: the mixed window is full of children of r0 plus one grandchild and an orphan.
    const mixed: S[] = [
      ...Array.from({ length: 250 }, (_, i) => ({ id: `c${i}`, parentID: "r0" })),
      { id: "g1", parentID: "c3" },
      { id: "x1", parentID: "unknown-root" },
      { id: "r0" },
    ]
    const ids = new Set(mergeSessionWindows(roots, mixed).map((s) => s.id))
    for (let i = 0; i < 100; i++) expect(ids.has(`r${i}`)).toBe(true)
    expect(ids.has("c0")).toBe(true)
    expect(ids.has("c249")).toBe(true)
    expect(ids.has("g1")).toBe(true)
    expect(ids.has("x1")).toBe(false)
    expect(ids.size).toBe(100 + 250 + 1)
  })

  test("a parent cycle is dropped, not looped on", () => {
    const merged = mergeSessionWindows([{ id: "r" }], [
      { id: "a", parentID: "b" },
      { id: "b", parentID: "a" },
    ])
    expect(merged.map((s) => s.id)).toEqual(["r"])
  })
})
