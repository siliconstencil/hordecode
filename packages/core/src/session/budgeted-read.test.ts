import { describe, test, expect } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { readBudgeted, readBudgetedSectionAware } from "./budgeted-read"
import { CHECKPOINT_TEMPLATE, MEMORY_TEMPLATE } from "./checkpoint-templates"
import { Token } from "../util/token"

async function fixture(name: string, content: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "budgeted-read-"))
  const file = path.join(dir, name)
  await writeFile(file, content)
  return file
}

function bodyLines(prefix: string, count: number) {
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(i).padStart(4, "0")} ${"a".repeat(40)}`)
}

function contentLines(text: string) {
  return text.split("\n\n⚠️")[0].split("\n").filter((line) => line.length > 0)
}

describe("readBudgeted budget and line boundaries", () => {
  test("never exceeds the budget and keeps whole lines", async () => {
    const lines = bodyLines("note", 500)
    const file = await fixture("notes.md", lines.join("\n") + "\n")
    const budget = 200
    const result = await readBudgeted(file, budget)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(budget)
    expect(result!.text).toContain("Truncated")
    expect(contentLines(result!.text).every((line) => lines.includes(line))).toBe(true)
  })

  test("section-aware reader bounds a file with no sections at any level", async () => {
    const lines = bodyLines("plain", 500)
    const file = await fixture("plain.md", lines.join("\n") + "\n")
    const budget = 300
    const result = await readBudgetedSectionAware(file, budget, 3)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(budget)
    expect(result!.text).toContain("Truncated")
    expect(contentLines(result!.text).every((line) => lines.includes(line))).toBe(true)
  })

  test("section-aware reader keeps headers and cuts a body on a line boundary", async () => {
    const body = bodyLines("body", 300)
    const text = `# Memory\n\n## Rules\n\n${body.join("\n")}\n\n## Architecture decisions\n\nshort body\n`
    const file = await fixture("MEMORY.md", text)
    const budget = 400
    const result = await readBudgetedSectionAware(file, budget, 2)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(budget)
    expect(result!.text).toContain("## Rules")
    expect(result!.text).toContain("## Architecture decisions")
    expect(contentLines(result!.text).every((line) => text.includes(line))).toBe(true)
  })
})

describe("readBudgetedSectionAware section levels", () => {
  test("truncates an over-budget checkpoint parsed at level 3", async () => {
    const file = await fixture("checkpoint.md", CHECKPOINT_TEMPLATE.replace("(none yet)", "x".repeat(60_000)))
    const budget = 11_000
    const result = await readBudgetedSectionAware(file, budget, 3)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(budget + 100)
  })

  test("returns a MEMORY_TEMPLATE file under budget byte-identical", async () => {
    const file = await fixture("MEMORY.md", MEMORY_TEMPLATE)
    const result = await readBudgetedSectionAware(file, 100_000)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(false)
    expect(result!.text).toBe(MEMORY_TEMPLATE)
  })

  test("truncates an over-budget MEMORY_TEMPLATE file and keeps section headers", async () => {
    const file = await fixture("MEMORY-big.md", MEMORY_TEMPLATE.replace("(none yet)", "y".repeat(20_000)))
    const result = await readBudgetedSectionAware(file, 1_000)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(result!.text).toContain("## Project context")
    expect(result!.text).toContain("## Rules")
    expect(result!.text).toContain("## Architecture decisions")
    expect(result!.text).toContain("## Discovered durable knowledge")
  })

  test("keeps the memory spill index line under a small budget", async () => {
    const text = `# Project memory\n\n## Rules\n- See MEMORY-rules.md (12 entries) — rules moved by dream\n${"w".repeat(20_000)}\n`
    const file = await fixture("MEMORY.md", text)
    const result = await readBudgetedSectionAware(file, 500, 2)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(result!.text).toContain("- See MEMORY-rules.md (12 entries)")
  })

  test("falls back to level 2 for a legacy '## ' checkpoint at level 3", async () => {
    const legacy = `# Legacy checkpoint\n\n## Execution context\n${"z".repeat(60_000)}\n`
    const file = await fixture("legacy.md", legacy)
    const budget = 2_000
    const result = await readBudgetedSectionAware(file, budget, 3)
    expect(result).toBeDefined()
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(budget + 100)
  })
})
