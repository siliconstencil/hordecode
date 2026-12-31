import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"

const prompt = (name: string) => readFile(path.join(import.meta.dir, "../src/prompt", name), "utf8")

describe("curator prompts read memory spillover files", () => {
  test("dream.txt reads spillover files and states the spill invariant", async () => {
    const text = await prompt("dream.txt")
    expect(text).toMatch(/also Read any spillover files referenced/i)
    expect(text).toContain("- See MEMORY-<topic>.md")
    // MiMo 0.1.12 dream.txt:137 keeps the size target soft.
    expect(text).toContain("under 200 lines and 10KB when possible")
  })

  test("distill.txt reads spillover files", async () => {
    const text = await prompt("distill.txt")
    expect(text).toMatch(/also Read any spillover files referenced/i)
    expect(text).toContain("- See MEMORY-<topic>.md")
  })

  test("dream.txt merges duplicates instead of appending", async () => {
    const text = await prompt("dream.txt")
    expect(text).toMatch(/merge duplicates instead of appending/i)
  })
})
