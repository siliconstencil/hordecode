import { describe, expect, test } from "bun:test"
import { buildSessionTree, isToggleValue, toggleParentID, treeRowValue } from "../../src/component/session-tree"
import { nestSubagentRows, nestSubagentRowsBounded, subagentDepth, filterSupervisorList } from "../../src/feature-plugins/sidebar/supervisor"

type S = { id: string; parentID?: string; time: { updated: number } }
function fixture() {
  const s: S[] = [{ id: "R", time: { updated: 500 } }]
  for (let i = 1; i <= 10; i++) s.push({ id: `c${i}`, parentID: "R", time: { updated: 100 + i * 40 } })
  for (let i = 1; i <= 3; i++) s.push({ id: `g${i}`, parentID: "c9", time: { updated: 470 + i } })
  for (let i = 1; i <= 20; i++) s.push({ id: `o${i}`, time: { updated: 50 + i * 25 } })
  const roots = s.filter((x) => !x.parentID).toSorted((a, b) => b.time.updated - a.time.updated).map((x) => x.id)
  return { s, roots }
}
const render = (rows: ReturnType<typeof buildSessionTree>) =>
  rows.map((r) => "-".repeat(r.depth) + (r.kind === "session" ? r.id : r.kind === "more" ? `+${r.hidden}` : "^"))

describe("session tree", () => {
  test("children sit under their parent, newest first, collapsed beyond 3", () => {
    const { s, roots } = fixture()
    const rows = render(buildSessionTree({ sessions: s, rootOrder: roots, listableChild: () => true, expanded: new Set() }))
    expect(rows.slice(0, 10)).toEqual(["o20", "o19", "R", "-c10", "-c9", "--g3", "--g2", "--g1", "-c8", "-+7"])
    expect(rows).toHaveLength(28)
    expect(rows.slice(10)).toEqual(Array.from({ length: 18 }, (_, i) => `o${18 - i}`))
  })

  test("expanding shows every child and a fewer row; roots keep recency order", () => {
    const { s, roots } = fixture()
    const rows = render(buildSessionTree({ sessions: s, rootOrder: roots, listableChild: () => true, expanded: new Set(["R"]) }))
    expect(rows).toHaveLength(35)
    expect(rows.indexOf("-c1")).toBe(rows.indexOf("-^") - 1)
    expect(rows.filter((r) => !r.startsWith("-"))).toEqual(roots)
  })

  test("a hidden current child is revealed", () => {
    const { s, roots } = fixture()
    const rows = render(buildSessionTree({ sessions: s, rootOrder: roots, listableChild: () => true, expanded: new Set(), reveal: ["c2"] }))
    expect(rows).toContain("-c2")
    expect(rows).toContain("-^")
  })

  test("non-listable children and their subtree are dropped", () => {
    const { s, roots } = fixture()
    const rows = render(
      buildSessionTree({ sessions: s, rootOrder: roots, listableChild: (x) => x.id !== "c9", expanded: new Set() }),
    )
    expect(rows).not.toContain("-c9")
    expect(rows).not.toContain("--g1")
  })

  test("search results: orphan children become rows, children with a listed parent nest", () => {
    const { s: full } = fixture()
    const s = full.filter((x) => ["g2", "c9", "c3", "R"].includes(x.id))
    const rows = render(
      buildSessionTree({ sessions: s, rootOrder: ["g2", "c9", "c3"], listableChild: () => true, expanded: new Set(), orphansAsRoots: true }),
    )
    expect(rows).toEqual(["g2", "c9", "c3"])
    const nested = render(
      buildSessionTree({ sessions: s, rootOrder: ["R", "c3"], listableChild: () => true, expanded: new Set(), orphansAsRoots: true }),
    )
    expect(nested).toEqual(["R", "-c9", "--g2", "-c3"])
  })

  test("skip keeps a pinned child out of the tree and cycles terminate", () => {
    const s: S[] = [
      { id: "a", time: { updated: 3 } },
      { id: "b", parentID: "a", time: { updated: 2 } },
      { id: "x", parentID: "y", time: { updated: 1 } },
      { id: "y", parentID: "x", time: { updated: 1 } },
    ]
    expect(render(buildSessionTree({ sessions: s, rootOrder: ["a", "x"], listableChild: () => true, expanded: new Set(), skip: new Set(["b"]) }))).toEqual(["a"])
  })

  test("toggle values round-trip and never collide with session ids", () => {
    const v = treeRowValue({ kind: "more", parentID: "ses_1", hidden: 2, depth: 1, rootID: "ses_1" })
    expect(isToggleValue(v)).toBe(true)
    expect(toggleParentID(v)).toBe("ses_1")
    expect(isToggleValue("ses_1")).toBe(false)
  })
})

describe("sidebar nesting", () => {
  const parents: Record<string, string | undefined> = { c1: "R", c2: "R", g1: "c1", gg1: "g1", other: "X" }
  const store = { get: (id: string) => (id in parents ? { parentID: parents[id] } : undefined) }
  const row = (id: string, t: number) => ({ supervisor_id: id, session_id: id, mode: "subagent", status: "completed", agent: "general", description: id, time_updated: t })

  test("depth and inclusion", () => {
    expect(subagentDepth("c1", "R", store)).toBe(1)
    expect(subagentDepth("gg1", "R", store)).toBe(3)
    expect(subagentDepth("other", "R", store)).toBeUndefined()
    const all = [row("c1", 1), row("g1", 2), row("gg1", 3), row("other", 4)]
    expect(filterSupervisorList(all, "R", store).map((r) => r.session_id)).toEqual(["c1", "g1", "gg1"])
  })

  test("nested rows follow their parent", () => {
    const out = nestSubagentRows([row("c2", 5), row("c1", 1)], [row("g1", 2), row("gg1", 3)], store)
    expect(out.map((o) => `${o.depth}:${o.row.session_id}`)).toEqual(["0:c2", "0:c1", "1:g1", "2:gg1"])
  })

  // Docs say 3 newest finished per level; nested levels were uncapped.
  test("nested levels keep the 3 newest finished unless expanded", () => {
    const tree: Record<string, string> = { P: "R", G1: "P", G2: "P", G3: "P", G4: "P" }
    const treeStore = { get: (id: string) => (id in tree ? { parentID: tree[id] } : undefined) }
    const grandchildren = [row("G1", 1), row("G2", 2), row("G3", 3), row("G4", 4)]
    const collapsed = nestSubagentRowsBounded([row("P", 9)], grandchildren, treeStore, false)
    expect(collapsed.rows.map((o) => `${o.depth}:${o.row.session_id}`)).toEqual(["0:P", "1:G4", "1:G3", "1:G2"])
    expect(collapsed.hidden).toBe(1)
    const open = nestSubagentRowsBounded([row("P", 9)], grandchildren, treeStore, true)
    expect(open.rows).toHaveLength(5)
    expect(open.hidden).toBe(0)
  })
})
