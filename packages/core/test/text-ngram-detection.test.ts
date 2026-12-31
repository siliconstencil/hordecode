import { describe, expect, it } from "bun:test"
import { createTextNgramMonitor } from "@opencode-ai/core/session/prompt/text-ngram-detection"

describe("createTextNgramMonitor", () => {
  it("detects a repeating n-gram", () => {
    const monitor = createTextNgramMonitor()
    const repeated = Array.from({ length: 25 }, () => "alpha beta gamma delta").join(" ")
    expect(monitor.append(repeated)).toBe(true)
  })

  it("ignores prose that does not repeat a block", () => {
    const monitor = createTextNgramMonitor()
    expect(monitor.append("the quick brown fox jumps over the lazy dog and keeps on walking home")).toBe(false)
  })
})
