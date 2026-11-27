import { describe, expect, it } from "bun:test"
import { advertisedTools } from "@opencode-ai/core/session/tool-schema"

// CWS2: the core runLoop must advertise only the tools named by
// ForkContext.toolSchema, the same way opencode request.ts:229-234 does.

const tools = [{ name: "read" }, { name: "write" }, { name: "bash" }]

describe("advertisedTools", () => {
  it("keeps every tool when the fork context carries no schema", () => {
    expect(advertisedTools(tools)).toEqual(tools)
    expect(advertisedTools(tools, undefined)).toEqual(tools)
  })

  it("keeps only the tools named in the fork schema, in request order", () => {
    expect(advertisedTools(tools, ["bash", "read"])).toEqual([{ name: "read" }, { name: "bash" }])
  })

  it("advertises nothing for an empty schema", () => {
    expect(advertisedTools(tools, [])).toEqual([])
  })

  it("ignores a schema name with no tool definition", () => {
    expect(advertisedTools(tools, ["read", "task"])).toEqual([{ name: "read" }])
  })
})
