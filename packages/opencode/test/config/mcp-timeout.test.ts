import { describe, expect, test } from "bun:test"
import { ConfigMCPV1 } from "@opencode-ai/core/v1/config/mcp"
import { ConfigParse } from "@/config/parse"

const parse = (value: unknown) => ConfigParse.schema(ConfigMCPV1.Info, value, "test:mcp-timeout")

describe("MCP timeout config schema", () => {
  test("accepts a timeout object with per-request limits", () => {
    const parsed = parse({
      type: "local",
      command: ["mcp-server"],
      timeout: { startup: 1000, catalog: 2000, idle: 40, execution: 120 },
    })
    expect(parsed.timeout).toEqual({ startup: 1000, catalog: 2000, idle: 40, execution: 120 })
  })

  test("accepts a partial timeout object", () => {
    const parsed = parse({ type: "local", command: [], timeout: { idle: 40, execution: 120 } })
    expect(parsed.timeout).toEqual({ idle: 40, execution: 120 })
  })

  test("accepts a bare number timeout", () => {
    const local = parse({ type: "local", command: [], timeout: 5000 })
    const remote = parse({ type: "remote", url: "https://example.com/mcp", timeout: 5000 })
    expect(local.timeout).toBe(5000)
    expect(remote.timeout).toBe(5000)
  })

  test("accepts object timeouts on remote servers", () => {
    const parsed = parse({
      type: "remote",
      url: "https://example.com/mcp",
      timeout: { startup: 1000, catalog: 2000, idle: 3000, execution: 4000 },
    })
    expect(parsed.timeout).toEqual({ startup: 1000, catalog: 2000, idle: 3000, execution: 4000 })
  })

  test("rejects zero and negative limits", () => {
    expect(() => parse({ type: "local", command: [], timeout: 0 })).toThrow()
    expect(() => parse({ type: "local", command: [], timeout: { idle: 0 } })).toThrow()
    expect(() => parse({ type: "local", command: [], timeout: { execution: -1 } })).toThrow()
    expect(() => parse({ type: "remote", url: "https://example.com/mcp", timeout: { startup: 0 } })).toThrow()
  })
})
