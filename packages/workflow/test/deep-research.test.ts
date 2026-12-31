import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { evalScript } from "../src/sandbox"
import { parseMeta } from "../src/meta"

const RAW = readFileSync(join(import.meta.dir, "../src/builtin/deep-research.js"), "utf8")
const parsed = parseMeta(RAW)
if (!parsed.ok) throw new Error(parsed.error)
const SOURCE = parsed.body

const makeRun = (
  opts: {
    stale?: Record<string, string>
    sourced?: boolean
    review?: unknown
    fix?: unknown
    delta?: string[]
    reflect?: null
    failResearchAt?: number
    failMode?: "null" | "nofile"
    brief?: string | null
  } = {},
) => {
  const files = new Map<string, string>(Object.entries(opts.stale ?? {}))
  const calls: string[] = []
  const agentCalls: { label: string; timeoutMs?: number; prompt: string }[] = []
  let researchCalls = 0
  const hooks = {
    phase: () => undefined,
    log: () => undefined,
    glob: (pattern: string) => [...files.keys()].filter((f) => new Bun.Glob(pattern).match(f)),
    exists: (file: string) => files.has(file),
    readFile: (file: string) => files.get(file) ?? null,
    writeFile: (file: string, content: string) => {
      files.set(file, content)
      return true
    },
    agent: (prompt: string, o?: { label?: string; timeoutMs?: number }) => {
      const label = o?.label ?? ""
      calls.push(label || prompt.slice(0, 30))
      agentCalls.push({ label, timeoutMs: o?.timeoutMs, prompt })
      if (prompt.includes("scoping step")) {
        files.set("/ws/findings/run-1/brief.md", "# Research Brief\n")
        return opts.brief === undefined ? "ok" : opts.brief
      }
      if (prompt.includes("planning step")) return { briefContext: "ctx", angles: ["a", "b"] }
      if (prompt.includes("research sub-agent")) {
        const n = prompt.match(/findings\/F(\d+)\.md/)?.[1] ?? "1"
        researchCalls++
        if (opts.failResearchAt === researchCalls) {
          if (opts.failMode === "nofile") return "done"
          return null
        }
        const body = opts.sourced === false
          ? `# F${n}: a\n\n## Findings\n\n## Dead ends\n- SEARCH UNAVAILABLE\n`
          : `# F${n}: a\n\n## Findings\n\n### [1] claim\n- quote: "q"\n- url: https://example.com/${n}\n`
        files.set(`/ws/findings/run-1/findings/F${n}.md`, body)
        return "done"
      }
      if (prompt.includes("reflection step") && opts.reflect === null) return null
      if (prompt.includes("reflection step")) return { deltaAngles: opts.delta ?? [], openQuestions: [] }
      if (prompt.includes("SOLE writer")) {
        files.set("/ws/findings/run-1/REPORT.md", "# Report\n\nClaim [1].\n\n## Sources\n1. https://example.com/1\n")
        return "written"
      }
      if (prompt.includes("independent reviewer")) {
        if (opts.review !== undefined) return opts.review
        return { critical: 0, summary: "clean" }
      }
      if (label === "fix") {
        if (opts.fix !== undefined) return opts.fix
        return { remaining: 0 }
      }
      return null
    },
  }
  const run = evalScript(SOURCE, hooks as never, {
    args: {
      question: "q",
      today: "2026-12-14",
      dir: "/ws",
      runId: "run-1",
      depth: opts.delta ? "standard" : "quick",
    },
  })
  return { run, files, calls, agentCalls }
}

describe("deep-research per-run state", () => {
  test("writes every artifact under findings/<runId>/ and ignores stale workspace files", async () => {
    const { run, files } = makeRun({
      stale: {
        "/ws/brief.md": "OLD BRIEF",
        "/ws/plan.json": JSON.stringify({ briefContext: "old", angles: ["stale"] }),
        "/ws/findings/F1.md": "OLD FINDING https://stale.example/x",
        "/ws/REPORT.md": "OLD REPORT",
      },
    })
    const result = (await run) as Record<string, unknown>
    expect(result.outputDir).toBe("/ws/findings/run-1")
    expect(result.report).toBe("/ws/findings/run-1/REPORT.md")
    expect(files.get("/ws/findings/run-1/brief.md")).toContain("Research Brief")
    expect(files.get("/ws/findings/run-1/plan.json")).toContain("\"a\"")
    expect(files.get("/ws/findings/run-1/findings/F1.md")).toContain("https://example.com/1")
    expect(files.get("/ws/findings/run-1/REPORT.md")).toContain("Claim [1]")
    expect(files.get("/ws/brief.md")).toBe("OLD BRIEF")
    expect(files.get("/ws/REPORT.md")).toBe("OLD REPORT")
  })

  test("fails closed when the reviewer returns nothing", async () => {
    const { run } = makeRun({ review: null })
    await expect(run).rejects.toThrow(/failed at Review: reviewer returned no result[\s\S]*Partial outputs: \/ws\/findings\/run-1/)
  })

  test("a reflection step that returns nothing fails the run and leaves no empty gap list", async () => {
    const { run, files } = makeRun({ delta: [], reflect: null })
    await expect(run).rejects.toThrow("failed at Reflect")
    expect(files.has("/ws/findings/run-1/reflect.json")).toBe(false)
  })

  test("the result says whether the final report was reviewed", async () => {
    const clean = (await makeRun().run) as { reviewStatus: string }
    expect(clean.reviewStatus).toBe("no critical finding")
    const fixed = (await makeRun({ review: { critical: 2, summary: "bad" } }).run) as { reviewStatus: string }
    expect(fixed.reviewStatus).toContain("not reviewed again")
  })

  test("the result says how many critical findings the fix step left", async () => {
    const left = (await makeRun({ review: { critical: 17, summary: "bad" }, fix: { remaining: 12 } }).run) as { reviewStatus: string }
    expect(left.reviewStatus).toContain("12 of 17 critical findings are still in the report")
  })

  test("a written brief counts when the agent ends without a closing text", async () => {
    expect(((await makeRun({ brief: "" }).run) as { report: string }).report).toBe("/ws/findings/run-1/REPORT.md")
    // What agent() gives the script for an empty closing text.
    expect(((await makeRun({ brief: null }).run) as { report: string }).report).toBe("/ws/findings/run-1/REPORT.md")
  })

  test("a fix agent that returns nothing fails the run", async () => {
    const { run } = makeRun({ review: { critical: 1, summary: "bad" }, fix: null })
    await expect(run).rejects.toThrow(/failed at Fix: fix agent returned no result/)
  })

  test("no sourced findings (web search unavailable) fails instead of writing an unsourced report", async () => {
    const { run, files } = makeRun({ sourced: false })
    await expect(run).rejects.toThrow(/research unavailable: web search produced no sourced findings/)
    expect(files.has("/ws/findings/run-1/REPORT.md")).toBe(false)
  })

  test("a round-1 research sub-agent returning null fails the run", async () => {
    const { run, files } = makeRun({ failResearchAt: 1, failMode: "null" })
    await expect(run).rejects.toThrow(/failed at Research: 1 of 2 research sub-agents/)
    expect(files.has("/ws/findings/run-1/REPORT.md")).toBe(false)
  })

  test("a round-1 research sub-agent that reports done but writes no file fails the run", async () => {
    const { run } = makeRun({ failResearchAt: 1, failMode: "nofile" })
    await expect(run).rejects.toThrow(/failed at Research: .*F1\.md missing/)
  })

  test("a delta research sub-agent returning null fails the run", async () => {
    const { run } = makeRun({ delta: ["c"], failResearchAt: 3, failMode: "null" })
    await expect(run).rejects.toThrow(/failed at Research \(delta\): 1 of 1 research sub-agents/)
  })

  test("every agent call receives a bounded timeout", async () => {
    const { run, agentCalls } = makeRun()
    await run
    expect(agentCalls.length).toBeGreaterThan(4)
    for (const call of agentCalls) {
      expect(typeof call.timeoutMs).toBe("number")
      expect(call.timeoutMs).toBeGreaterThan(0)
      expect(call.timeoutMs).toBeLessThanOrEqual(12 * 60 * 60 * 1000)
    }
  })
})
