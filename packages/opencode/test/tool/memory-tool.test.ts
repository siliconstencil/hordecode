import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { Parameters } from "../../src/tool/memory"

describe("memory tool parameters", () => {
  test("accepts the read-only episodic scope", () => {
    const decoded = Schema.decodeUnknownSync(Parameters)({ query: "x", scope: "episodic" })
    expect(decoded.scope).toBe("episodic")
  })
})

// T7 (RB1): the shipped docs, the tool files and the guide must agree that
// there are eight memory tools and that search is hybrid, not BM25-only.
describe("memory documentation", () => {
  const dir = path.join(import.meta.dir, "../../src/tool")

  test("the shipped description names hybrid ranking and no retired tool", () => {
    const text = readFileSync(path.join(dir, "memory.txt"), "utf8")
    expect(text.toLowerCase()).toContain("hybrid")
    expect(text).not.toContain("memory_recall")
  })

  test("exactly eight memory tools are shipped", () => {
    const names = readdirSync(dir)
      .filter((name) => name.startsWith("memory") && name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .filter((name) => readFileSync(path.join(dir, name), "utf8").includes("Tool.define("))
      .sort()
    expect(names).toEqual([
      "memory-add.ts",
      "memory-dump.ts",
      "memory-forget.ts",
      "memory-gc.ts",
      "memory-session.ts",
      "memory-status.ts",
      "memory-update.ts",
      "memory.ts",
    ])
  })
})
