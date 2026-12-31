import { describe, expect, it } from "bun:test"
import { withExtraPermission } from "../src/spawn"

const allow = (permission: string, pattern: string) => ({ permission, pattern, action: "allow" as const })

describe("withExtraPermission", () => {
  it("returns the base unchanged without extra rules", () => {
    expect(withExtraPermission(undefined, undefined)).toBeUndefined()
    const base = [allow("read", "*")]
    expect(withExtraPermission(base, [])).toBe(base)
  })

  it("appends extra rules after the base so they win", () => {
    const base = [{ permission: "skill", pattern: "harness:*", action: "deny" as const }]
    expect(withExtraPermission(base, [allow("skill", "harness:*")])).toEqual([base[0]!, allow("skill", "harness:*")])
    expect(withExtraPermission(undefined, [allow("skill", "harness:*")])).toEqual([allow("skill", "harness:*")])
  })
})
