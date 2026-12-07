import { describe, expect, it } from "bun:test"
import { parseMeta } from "../src/meta"

const script = (meta: string) => `export const meta = ${meta}\nreturn "body"\n`

describe("parseMeta permissions manifest", () => {
  it("accepts a well-formed permissions manifest", () => {
    const result = parseMeta(
      script(
        `{ name: "n", description: "d", permissions: [{ permission: "bash", patterns: ["rm *"], always: ["rm *"], reason: "cleanup" }] }`,
      ),
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.meta.permissions).toEqual([
      { permission: "bash", patterns: ["rm *"], always: ["rm *"], reason: "cleanup" },
    ])
  })

  it("rejects permissions that are not an array", () => {
    const result = parseMeta(script(`{ name: "n", description: "d", permissions: "bash" }`))

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("permissions must be an array")
  })

  it("rejects a permission entry without a non-empty permission string", () => {
    const result = parseMeta(script(`{ name: "n", description: "d", permissions: [{}] }`))

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("non-empty `permission` string")
  })

  it("rejects patterns that are not a string array", () => {
    const result = parseMeta(
      script(`{ name: "n", description: "d", permissions: [{ permission: "bash", patterns: "rm *" }] }`),
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("patterns must be an array of strings")
  })

  it("rejects reason that is not a string", () => {
    const result = parseMeta(
      script(`{ name: "n", description: "d", permissions: [{ permission: "bash", reason: 5 }] }`),
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("reason must be a string")
  })
})
