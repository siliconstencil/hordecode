import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"

const prompt = (name: string) => readFile(path.join(import.meta.dir, "../src/prompt", name), "utf8")

describe("curator prompts keep MiMo 0.1.12 text", () => {
  test("distill.txt keeps the MiMo Phase 6 wording without the extra write paragraph", async () => {
    const text = await prompt("distill.txt")
    expect(text).toContain("After writing, verify referenced file paths with Glob")
    expect(text).not.toContain("Write skills to")
  })
})
