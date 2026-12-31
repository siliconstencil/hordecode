import { describe, expect, test } from "bun:test"
import { subagentRows } from "../../src/feature-plugins/sidebar/supervisor"

describe("sidebar subagent rows keep finished work", () => {
  const row = (id: string, status: string, at: number) => ({ id, status, time_updated: at })
  test("live first, then finished newest first; finished rows never age out", () => {
    const list = [row("a", "completed", 10), row("b", "running", 5), row("c", "failed", 30)]
    expect(subagentRows(list, false).rows.map((r) => r.id)).toEqual(["b", "c", "a"])
  })
  test("beyond the limit finished rows collapse behind a 'more done' toggle", () => {
    const list = [1, 2, 3, 4, 5].map((n) => row(`d${n}`, "completed", n))
    const collapsed = subagentRows(list, false)
    expect(collapsed.rows.map((r) => r.id)).toEqual(["d5", "d4", "d3"])
    expect(collapsed.hidden).toBe(2)
    const expanded = subagentRows(list, true)
    expect(expanded.rows.length).toBe(5)
    expect(expanded.hidden).toBe(0)
  })
})
