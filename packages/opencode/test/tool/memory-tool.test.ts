import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { hitMetadata, Parameters } from "../../src/tool/memory"

describe("memory tool parameters", () => {
  test("accepts the read-only episodic scope", () => {
    const decoded = Schema.decodeUnknownSync(Parameters)({ query: "x", scope: "episodic" })
    expect(decoded.scope).toBe("episodic")
  })
})

describe("memory hit metadata", () => {
  test("records every returned hit id and path", () => {
    const meta = hitMetadata([
      { id: 7, path: "/memory/projects/p/a.md", scope: "projects", scope_id: "p", type: "fact", score: 0.5 },
      { id: 9, path: "/memory/global/b.md", scope: "global", scope_id: "", type: "decision", score: 0.25 },
    ])
    expect(meta.hits).toEqual([
      { id: 7, path: "/memory/projects/p/a.md", scope: "projects", scope_id: "p", type: "fact", score: 0.5 },
      { id: 9, path: "/memory/global/b.md", scope: "global", scope_id: "", type: "decision", score: 0.25 },
    ])
  })

  test("is empty for no results", () => {
    expect(hitMetadata([])).toEqual({ hits: [] })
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

  test("the shipped description notes that session checkpoints are indexed", () => {
    const text = readFileSync(path.join(dir, "memory.txt"), "utf8")
    expect(text).toContain("Session checkpoints")
    expect(text).toContain("checkpoint-writer subagent are also indexed")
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
