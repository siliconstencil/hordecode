import { describe, test, expect } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { readBudgetedSectionAware } from "./budgeted-read"
import { CHECKPOINT_TEMPLATE, MEMORY_TEMPLATE } from "./checkpoint-templates"
import { Token } from "../util/token"

async function fixture(name: string, content: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "budgeted-read-"))
  const file = path.join(dir, name)
  await writeFile(file, content)
  return file
}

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
