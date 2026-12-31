import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { ConfigMCP } from "../../src/config/mcp"

const decode = Schema.decodeUnknownSync(ConfigMCP.Info)

describe("ConfigMCP timeout schema", () => {
  it("accepts the deprecated request timeout alias", () => {
    const decoded = decode({
      type: "local",
      command: ["node"],
      timeout: { request: 5000 },
    })
    expect(decoded.timeout?.request).toBe(5000)
  })
})

describe("ConfigMCP.fromClaude", () => {
  it("maps a bare local timeout to execution", () => {
    const result = ConfigMCP.fromClaude("local", {
      type: "stdio",
      command: "node",
      args: ["server.js"],
      timeout: 5000,
    })
    expect("config" in result && result.config.timeout).toEqual({ execution: 5000 })
  })

  it("maps a bare remote timeout to execution", () => {
    const result = ConfigMCP.fromClaude("remote", {
      type: "http",
      url: "http://localhost:3000/mcp",
      timeout: 12000,
    })
    expect("config" in result && result.config.timeout).toEqual({ execution: 12000 })
  })

  it("maps an object timeout field by field", () => {
    const result = ConfigMCP.fromClaude("local", {
      type: "stdio",
      command: "node",
      args: [],
      timeout: { startup: 1000, idle: 2000 },
    })
    expect("config" in result && result.config.timeout).toEqual({ startup: 1000, idle: 2000 })
  })
})
