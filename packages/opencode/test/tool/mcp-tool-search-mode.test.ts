import { describe, expect, test } from "bun:test"
import {
  mcpToolDefinitionTokens,
  parseMcpToolSearchMode,
  shouldDeferMcpTools,
  type McpToolSearchEntry,
} from "@/tool/mcp-tool-search"

function entry(name: string, description = ""): McpToolSearchEntry {
  return { name, description, parameters: { type: "object" } }
}

describe("parseMcpToolSearchMode", () => {
  test("defaults to always", () => {
    expect(parseMcpToolSearchMode(undefined)).toEqual({ type: "always" })
    expect(parseMcpToolSearchMode("")).toEqual({ type: "always" })
    expect(parseMcpToolSearchMode("true")).toEqual({ type: "always" })
    expect(parseMcpToolSearchMode("1")).toEqual({ type: "always" })
    expect(parseMcpToolSearchMode(" TRUE ")).toEqual({ type: "always" })
    expect(parseMcpToolSearchMode("yes")).toEqual({ type: "always" })
  })

  test("false and 0 are never", () => {
    expect(parseMcpToolSearchMode("false")).toEqual({ type: "never" })
    expect(parseMcpToolSearchMode("0")).toEqual({ type: "never" })
    expect(parseMcpToolSearchMode(" FALSE ")).toEqual({ type: "never" })
  })

  test("auto uses the default percent", () => {
    expect(parseMcpToolSearchMode("auto")).toEqual({ type: "auto", percent: 10 })
    expect(parseMcpToolSearchMode("AUTO")).toEqual({ type: "auto", percent: 10 })
  })

  test("auto:N parses the percent in 0..100", () => {
    expect(parseMcpToolSearchMode("auto:0")).toEqual({ type: "auto", percent: 0 })
    expect(parseMcpToolSearchMode("auto:42")).toEqual({ type: "auto", percent: 42 })
    expect(parseMcpToolSearchMode("auto:100")).toEqual({ type: "auto", percent: 100 })
  })

  test("invalid auto:N falls back to the default percent", () => {
    expect(parseMcpToolSearchMode("auto:101")).toEqual({ type: "auto", percent: 10 })
    expect(parseMcpToolSearchMode("auto:-1")).toEqual({ type: "auto", percent: 10 })
    expect(parseMcpToolSearchMode("auto:not-a-number")).toEqual({ type: "auto", percent: 10 })
  })
})

describe("shouldDeferMcpTools", () => {
  const entries = [entry("alpha", "x".repeat(400))]
  const tokens = mcpToolDefinitionTokens(entries)

  test("always defers, including an empty catalog", () => {
    expect(shouldDeferMcpTools({ type: "always" }, entries, 1_000_000)).toBe(true)
    expect(shouldDeferMcpTools({ type: "always" }, [], 1_000_000)).toBe(true)
  })

  test("never exposes every schema, including an empty catalog", () => {
    expect(shouldDeferMcpTools({ type: "never" }, entries, 1)).toBe(false)
    expect(shouldDeferMcpTools({ type: "never" }, [], 1)).toBe(false)
  })

  test("auto under the default threshold does not defer", () => {
    expect(shouldDeferMcpTools({ type: "auto", percent: 10 }, entries, tokens * 20)).toBe(false)
  })

  test("auto over the default threshold defers", () => {
    expect(shouldDeferMcpTools({ type: "auto", percent: 10 }, entries, tokens * 5)).toBe(true)
  })

  test("auto:N raises and lowers the threshold", () => {
    expect(shouldDeferMcpTools({ type: "auto", percent: 50 }, entries, tokens * 5)).toBe(false)
    expect(shouldDeferMcpTools({ type: "auto", percent: 0 }, entries, tokens * 100)).toBe(true)
    expect(shouldDeferMcpTools({ type: "auto", percent: 100 }, entries, tokens * 100)).toBe(false)
  })

  test("auto treats an empty catalog as deferred", () => {
    expect(shouldDeferMcpTools({ type: "auto", percent: 10 }, [], 1_000_000)).toBe(true)
    expect(shouldDeferMcpTools({ type: "auto", percent: 100 }, [], 1_000_000)).toBe(true)
  })

  test("auto is sticky once deferred earlier", () => {
    expect(shouldDeferMcpTools({ type: "auto", percent: 10 }, entries, tokens * 20, true)).toBe(true)
    expect(shouldDeferMcpTools({ type: "auto", percent: 10 }, [], tokens * 20, true)).toBe(true)
  })
})
