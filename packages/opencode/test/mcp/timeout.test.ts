import { describe, expect, test } from "bun:test"
import { DEFAULT_TIMEOUTS, configKey, format, resolve, serverTimeout, toolTimeout } from "@/mcp/timeout"

describe("MCP timeout resolver", () => {
  test("defaults are startup 30s, catalog 30s, idle 60s, execution 60m", () => {
    expect(DEFAULT_TIMEOUTS).toEqual({
      startup: 30_000,
      catalog: 30_000,
      idle: 60_000,
      execution: 3_600_000,
    })
    expect(resolve(undefined)).toEqual(DEFAULT_TIMEOUTS)
  })

  test("a bare number maps to idle only", () => {
    expect(resolve(5_000)).toEqual({
      startup: 30_000,
      catalog: 30_000,
      idle: 5_000,
      execution: 3_600_000,
    })
  })

  test("object fields override defaults and leave others alone", () => {
    expect(resolve({ startup: 1_000, catalog: 2_000, idle: 3_000, execution: 4_000 })).toEqual({
      startup: 1_000,
      catalog: 2_000,
      idle: 3_000,
      execution: 4_000,
    })
    expect(resolve({ idle: 40, execution: 120 })).toEqual({
      startup: 30_000,
      catalog: 30_000,
      idle: 40,
      execution: 120,
    })
  })

  test("deprecated request aliases execution and yields to execution and legacy", () => {
    expect(resolve({ request: 5_000 })).toEqual({
      startup: 30_000,
      catalog: 30_000,
      idle: 60_000,
      execution: 5_000,
    })
    expect(resolve({ request: 5_000, execution: 7_000 })).toEqual({
      startup: 30_000,
      catalog: 30_000,
      idle: 60_000,
      execution: 7_000,
    })
    expect(resolve({ request: 5_000 }, 7_000)).toEqual({
      startup: 30_000,
      catalog: 7_000,
      idle: 60_000,
      execution: 5_000,
    })
  })

  test("legacy timeout maps to catalog and execution, and object fields win", () => {
    expect(resolve(undefined, 7_000)).toEqual({
      startup: 30_000,
      catalog: 7_000,
      idle: 60_000,
      execution: 7_000,
    })
    expect(resolve({ catalog: 1_500, idle: 400 }, 7_000)).toEqual({
      startup: 30_000,
      catalog: 1_500,
      idle: 400,
      execution: 7_000,
    })
    expect(resolve(2_500, 7_000)).toEqual({
      startup: 30_000,
      catalog: 7_000,
      idle: 2_500,
      execution: 7_000,
    })
  })

  test("format reports seconds, minutes, and raw milliseconds", () => {
    expect(format("startup", 30_000)).toBe("30s")
    expect(format("execution", 3_600_000)).toBe("60m")
    expect(format("idle", 60_000)).toBe("60s")
    expect(format("idle", 40)).toBe("40ms")
  })

  test("config keys and tool timeout errors name server, tool, limit, and key", () => {
    expect(configKey("weather", "idle")).toBe("mcp.weather.timeout.idle")
    expect(toolTimeout("weather", "forecast", "idle", 60_000).message).toBe(
      "MCP tool weather.forecast timed out: idle 60s (mcp.weather.timeout.idle)",
    )
    expect(toolTimeout("weather", "forecast", "execution", 3_600_000).message).toBe(
      "MCP tool weather.forecast timed out: execution 60m (mcp.weather.timeout.execution)",
    )
    expect(serverTimeout("weather", "startup", 30_000).message).toBe(
      "MCP server weather timed out: startup 30s (mcp.weather.timeout.startup)",
    )
  })
})
