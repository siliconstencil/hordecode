import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { evalScript } from "../src/sandbox"
import { parseMeta } from "../src/meta"

const RAW = readFileSync(join(import.meta.dir, "../src/builtin/fact-check.js"), "utf8")
const parsed = parseMeta(RAW)
if (!parsed.ok) throw new Error(parsed.error)
const SOURCE = parsed.body

const URL_A = "https://example.com/a"

const runFactCheck = (opts: { jury?: (unknown | null)[] | null; search?: boolean; timeouts?: (number | undefined)[] } = {}) => {
  let juryIdx = 0
  const hooks = {
    phase: () => undefined,
    log: () => undefined,
    agent: async (prompt: string, o?: { label?: string; timeoutMs?: number }) => {
      opts.timeouts?.push(o?.timeoutMs)
      if (prompt.includes("planning a research sweep")) {
        return { question: "q", lines: [{ topic: "t", query: "q" }] }
      }
      if (prompt.includes("one of several researchers")) {
        if (opts.search === false) return null
        return { hits: [{ url: URL_A, title: "A", fit: "high" }] }
      }
      if (prompt.includes("Read one source")) {
        return { tier: "primary", published: "2026", facts: [{ statement: "Adoption reached 42 percent in 2026", excerpt: "Adoption reached 42 percent in 2026.", weight: "key" }] }
      }
      if (prompt.includes("Fold together the facts")) {
        return { groups: [{ canonical: "Adoption reached 42 percent in 2026", members: [0], urls: [URL_A] }] }
      }
      if (prompt.includes("You are juror")) {
        const seq = opts.jury ?? []
        return seq[juryIdx++] ?? null
      }
      if (prompt.includes("Write the research report")) {
        return { answer: "Adoption reached 42 percent in 2026 [0].", findings: [{ point: "p", certainty: "high", sources: [URL_A], basis: "b" }], limits: "l" }
      }
      return null
    },
  }
  return evalScript(SOURCE, hooks as never, { args: "Is the adoption claim true?" }) as Promise<Record<string, unknown>>
}

const ok = { reject: false, reason: "supported", certainty: "high" }
const no = { reject: true, reason: "unsupported", certainty: "high" }

describe("fact-check outage and quorum", () => {
  test("all-null jury (provider outage) reports fact-check unavailable, not facts rejected", async () => {
    const result = await runFactCheck({ jury: null })
    expect(result.status).toBe("unavailable")
    expect(String(result.answer)).toContain("Fact-check unavailable")
    expect(String(result.answer)).not.toContain("rejected on crosscheck")
    expect(result.rejected).toEqual([])
    expect((result.stats as Record<string, number>).juryVotes).toBe(0)
  })

  test("a jury quorum of reject votes still rejects facts", async () => {
    const result = await runFactCheck({ jury: [no, no, no] })
    expect(result.status).toBe("rejected")
    expect(String(result.answer)).toContain("rejected on crosscheck")
    expect((result.rejected as unknown[]).length).toBe(1)
  })

  test("too few cast votes is inconclusive (unproven), not rejected", async () => {
    const result = await runFactCheck({ jury: [no, null, null] })
    expect(result.status).toBe("inconclusive")
    expect(String(result.answer)).toContain("only 1 of 3 jury votes returned")
    expect(result.rejected).toEqual([])
    expect((result.unproven as unknown[]).length).toBe(1)
  })

  test("two of three keep votes uphold the fact and produce the report", async () => {
    const result = await runFactCheck({ jury: [ok, ok, no] })
    expect(result.status).toBe("ok")
    expect(String(result.answer)).toContain("Adoption reached 42 percent")
  })

  test("no search results reports web search unavailable instead of a report", async () => {
    const result = await runFactCheck({ search: false })
    expect(result.status).toBe("unavailable")
    expect(String(result.answer)).toContain("Fact-check unavailable: web search was unavailable")
    expect(result.findings).toEqual([])
  })

  test("every agent call receives a bounded timeout", async () => {
    const timeouts: (number | undefined)[] = []
    await runFactCheck({ jury: [ok, ok, no], timeouts })
    expect(timeouts.length).toBeGreaterThan(3)
    for (const timeoutMs of timeouts) {
      expect(typeof timeoutMs).toBe("number")
      expect(timeoutMs).toBeGreaterThan(0)
      expect(timeoutMs).toBeLessThanOrEqual(12 * 60 * 60 * 1000)
    }
  })
})
