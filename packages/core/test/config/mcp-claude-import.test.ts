import { describe, expect, test } from "bun:test"
import { fromClaude } from "@opencode-ai/core/config/mcp"

type Loose = Record<string, unknown>

function asConfig(result: ReturnType<typeof fromClaude>) {
  if ("warning" in result) throw new Error(`expected config, got warning: ${result.warning}`)
  return result.config as unknown as Loose
}

function asWarning(result: ReturnType<typeof fromClaude>) {
  if (!("warning" in result)) throw new Error(`expected warning, got config: ${JSON.stringify(result.config)}`)
  return result.warning
}

describe("Claude Code MCP import", () => {
  test("sse entry is rejected with warning", () => {
    const r = fromClaude("sse1", { type: "sse", url: "https://example.com/mcp" })
    expect("warning" in r).toBe(true)
    expect(asWarning(r)).toContain('unsupported transport "sse"')
  })

  test("bad args type (not array) is rejected", () => {
    const r = fromClaude("badargs", { command: "node", args: "not-array" })
    expect("warning" in r).toBe(true)
    expect(asWarning(r)).toContain("args is not an array")
  })

  test("non-string command is rejected", () => {
    const r = fromClaude("badcmd", { command: 123, args: [] })
    expect("warning" in r).toBe(true)
    expect(asWarning(r)).toContain("command is not a string")
  })

  test("non-string url is rejected", () => {
    const r = fromClaude("badurl", { type: "remote", url: 123 })
    expect("warning" in r).toBe(true)
    expect(asWarning(r)).toContain("url is not a string")
  })

  test("type with missing fields gives missing command or url warning", () => {
    const r = fromClaude("missing", { type: "local" })
    expect("warning" in r).toBe(true)
    expect(asWarning(r)).toContain("missing command or url")
  })

  test("non-string headers are filtered out (only string values kept)", () => {
    const r = fromClaude("hdr", {
      type: "remote",
      url: "https://example.com/mcp",
      headers: { ok: "yes", badNum: 1, badObj: { a: 1 }, badNull: null, badBool: false },
    })
    const c = asConfig(r)
    expect(c.type).toBe("remote")
    expect(c.headers).toEqual({ ok: "yes" })
  })

  test("env and environment are merged, environment wins", () => {
    const only = asConfig(fromClaude("env", { command: "node", env: { A: "1", PORT: 3000, ON: true, BAD: { x: 1 } } }))
    expect(only.environment).toEqual({ A: "1", PORT: "3000", ON: "true" })
    const both = asConfig(fromClaude("both", { command: "node", environment: { A: "x" }, env: { A: "y", B: "z" } }))
    expect(both.environment).toEqual({ A: "x", B: "z" })
  })

  test("timeout as number maps to execution", () => {
    const r = asConfig(fromClaude("tn", { command: "node", timeout: 5000 }))
    expect(r.timeout).toEqual({ execution: 5000 })
  })

  test("timeout as object maps field by field; request is the old name of execution", () => {
    const of = (timeout: unknown) => asConfig(fromClaude("to", { command: "node", timeout })).timeout
    expect(of({ startup: 1, catalog: 2, idle: 3, execution: 4, request: 9, extra: 99 })).toEqual({
      startup: 1,
      catalog: 2,
      idle: 3,
      execution: 4,
    })
    expect(of({ request: 9 })).toEqual({ execution: 9 })
  })

  test("a timeout the config schema would refuse is left out", () => {
    for (const timeout of [0, -1, 1.5, "5000", { execution: 0 }, { idle: 2.5 }])
      expect([timeout, asConfig(fromClaude("t0", { command: "node", timeout })).timeout]).toEqual([timeout, undefined])
  })

  test("disabled and enabled mapping", () => {
    const disabledTrue = asConfig(fromClaude("d1", { command: "node", disabled: true }))
    const enabledFalse = asConfig(fromClaude("d2", { command: "node", enabled: false }))
    const enabledTrue = asConfig(fromClaude("d3", { command: "node", enabled: true }))
    const defaultEnabled = asConfig(fromClaude("d4", { command: "node" }))
    expect(disabledTrue.disabled).toBe(true)
    expect(enabledFalse.disabled).toBe(true)
    expect(enabledTrue.disabled).toBe(false)
    expect(defaultEnabled.disabled).toBe(false)
  })
})
