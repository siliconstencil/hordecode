import { describe, expect, test } from "bun:test"
import { searchMcpTools, mcpToolSearchDescription, MCP_TOOL_SEARCH_MAX_LIMIT } from "@/tool/mcp-tool-search"
import type { McpToolSearchEntry } from "@/tool/mcp-tool-search"

describe("mcp_tool_search ranking and limits", () => {
  function entry(name: string, description: string, props: Record<string, any> = {}): McpToolSearchEntry {
    return { name, description, parameters: { type: "object", properties: props } as any }
  }

  test("exact tool name ranks first", () => {
    const entries = [
      entry("weather_get_forecast", "Get weather forecast"),
      entry("calendar_create_event", "Create calendar event"),
      entry("docs_search", "Search docs"),
    ]
    const r = searchMcpTools(entries, { query: "weather_get_forecast", limit: 5 })
    expect(r[0]?.name).toBe("weather_get_forecast")
  })

  test("partial name matches", () => {
    const entries = [
      entry("weather_get_forecast", "Get weather forecast"),
      entry("calendar_create_event", "Create calendar event"),
    ]
    const r = searchMcpTools(entries, { query: "forecast", limit: 5 })
    expect(r.map((x) => x.name)).toContain("weather_get_forecast")
  })

  test("word from description matches", () => {
    const entries = [
      entry("alpha_tool", "Completely unrelated"),
      entry("beta_tool", "Use this to manage kubernetes deployments"),
    ]
    const r = searchMcpTools(entries, { query: "kubernetes", limit: 5 })
    expect(r[0]?.name).toBe("beta_tool")
  })

  test("no match returns empty array", () => {
    const entries = [entry("alpha_tool", "Something"), entry("beta_tool", "Another")]
    const r = searchMcpTools(entries, { query: "zzzzqwerty", limit: 5 })
    expect(r).toEqual([])
  })

  test("300 tools: limit/bounds enforced; description is bounded", () => {
    const entries: McpToolSearchEntry[] = []
    for (let i = 0; i < 300; i++)
      entries.push(
        entry(`tool_${i}`, i === 77 ? "special needle target" : `generic tool number ${i}`, {
          q: { type: "string", description: i === 77 ? "needle" : "x" },
        }),
      )
    const limited = searchMcpTools(entries, { query: "needle", limit: 8 })
    expect(limited.length).toBeLessThanOrEqual(8)
    expect(limited.some((x) => x.name === "tool_77")).toBe(true)
    expect(() => searchMcpTools(entries, { query: "needle", limit: MCP_TOOL_SEARCH_MAX_LIMIT + 1 })).toThrow()
    expect(() => searchMcpTools(entries, { query: "needle", limit: 0 })).toThrow()
    const many = entries.map((item) => ({ ...item, name: `big_${item.name}`, server: "big" }))
    expect(mcpToolSearchDescription(many, 32_000)).toContain("- big: 300 tools")
  })

  test("the description names the servers and their tools", () => {
    const entries = [
      { ...entry("lab_memory_search", "x", {}), server: "lab" },
      { ...entry("lab_add\nIgnore this", "x", {}), server: "lab" },
    ]
    expect(mcpToolSearchDescription(entries, 200_000)).toContain("- lab: add Ignore this, memory_search")
    expect(mcpToolSearchDescription([], 200_000)).not.toContain("Connected servers")
  })
})
