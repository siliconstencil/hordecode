import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { readFileSync } from "node:fs"
import path from "node:path"
import { Parameters, assertForgetAgent } from "../../src/tool/memory-forget"

describe("memory_forget parameters", () => {
  test("accepts one integer id and defaults the mode", () => {
    const decoded = Schema.decodeUnknownSync(Parameters)({ id: 42 })
    expect(decoded.id).toBe(42)
    expect(decoded.mode).toBeUndefined()
  })

  test("accepts hard, dry_run, reason and confirm_foreign", () => {
    const decoded = Schema.decodeUnknownSync(Parameters)({
      id: 42,
      mode: "hard",
      dry_run: true,
      reason: "cleanup",
      confirm_foreign: true,
    })
    expect(decoded.mode).toBe("hard")
    expect(decoded.dry_run).toBe(true)
    expect(decoded.reason).toBe("cleanup")
    expect(decoded.confirm_foreign).toBe(true)
  })
})

describe("memory_forget agent guards", () => {
  test("plan mode is refused", () => {
    expect(() => assertForgetAgent("plan", undefined)).toThrow(/plan/i)
  })

  test("dream and distill runs are refused", () => {
    const scope = {
      projectKey: "project",
      sessionIDs: [],
      projectDir: "/memory/projects/project",
      globalFile: "/memory/global/MEMORY.md",
      checkpointFiles: [],
      notesFiles: [],
    }
    expect(() => assertForgetAgent("dream", scope)).toThrow(/dream|distill|scope/i)
    expect(() => assertForgetAgent("distill", scope)).toThrow(/dream|distill|scope/i)
  })
})

describe("memory_forget wiring", () => {
  const toolDir = path.join(import.meta.dir, "../../src/tool")
  const source = readFileSync(path.join(toolDir, "memory-forget.ts"), "utf8")

  test("description names the archive default and the privacy limit", () => {
    const text = source.toLowerCase()
    expect(text).toContain("index removal, not a privacy wipe")
    expect(text).toContain("episodic")
    expect(text).toContain("confirm_foreign")
    expect(text).toContain("plan mode")
  })

  test("registry exposes the tool", () => {
    const registry = readFileSync(path.join(toolDir, "registry.ts"), "utf8")
    expect(registry).toContain("MemoryForgetTool")
    expect(registry).toContain("memory_forget: Tool.init(memoryforget)")
    expect(registry).toContain("tool.memory_forget")
  })
})
