import { afterAll, expect, test } from "bun:test"
import path from "path"
import os from "os"
import fs from "fs/promises"
import { readBudgeted, readBudgetedSectionAware } from "../../src/session/budgeted-read"
import { Token } from "@opencode-ai/core/util/token"

// Turkish (2-byte letters), CJK (3 bytes) and emoji (4 bytes, a surrogate pair).
const sample = "\u015fu \u00e7al\u0131\u015fma \u011f\u00fc\u00f6\u0130 \u6f22\u5b57 \u{1F600} "
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "token-bytes-"))
afterAll(() => fs.rm(dir, { recursive: true, force: true }))

test("the estimate counts UTF-8 bytes, so non-ASCII text is not undercounted", () => {
  expect(Token.estimate("\u00fc".repeat(400))).toBe(200)
  expect(Token.estimate("\u6f22".repeat(400))).toBe(300)
  expect(Token.estimate("a".repeat(400))).toBe(100)
})

test("byte slices stay inside the budget and never split a character", () => {
  const text = sample.repeat(20)
  for (let max = 0; max < 60; max++) {
    for (const part of [Token.slicePrefix(text, max), Token.sliceSuffix(text, max)]) {
      expect(Buffer.byteLength(part)).toBeLessThanOrEqual(max)
      expect(part.isWellFormed()).toBe(true)
    }
    expect(text.startsWith(Token.slicePrefix(text, max))).toBe(true)
    expect(text.endsWith(Token.sliceSuffix(text, max))).toBe(true)
  }
})

test("budgeted reads of non-ASCII files stay within the token budget", async () => {
  const flat = path.join(dir, "flat.md")
  const sections = path.join(dir, "sections.md")
  const lines = Array.from({ length: 200 }, () => sample).join("\n")
  await Bun.write(flat, lines)
  await Bun.write(sections, `## One\n${lines}\n## Two\n${lines}`)
  for (const result of [await readBudgeted(flat, 300), await readBudgetedSectionAware(sections, 300)]) {
    expect(result!.truncated).toBe(true)
    expect(Token.estimate(result!.text)).toBeLessThanOrEqual(300)
  }
})
