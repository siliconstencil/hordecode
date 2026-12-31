import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { evalScript } from "../src/sandbox"
import { parseMeta } from "../src/meta"

const RAW = readFileSync(join(import.meta.dir, "../src/builtin/research-experiment.js"), "utf8")
const parsed = parseMeta(RAW)
if (!parsed.ok) throw new Error(parsed.error)
const SOURCE = parsed.body

const makeRun = (opts: { audit?: unknown; report?: unknown; reportWrites?: boolean; metric?: number; undo?: unknown } = {}) => {
  const files = new Map<string, string>()
  const calls: { prompt: string; timeoutMs?: number }[] = []
  const dir = "/ws"
  const hooks = {
    phase: () => undefined,
    log: () => undefined,
    exists: (file: string) => files.has(file),
    readFile: (file: string) => files.get(file) ?? null,
    writeFile: (file: string, content: string) => {
      files.set(file, content)
      return true
    },
    agent: (prompt: string, o?: { label?: string; timeoutMs?: number }) => {
      calls.push({ prompt, timeoutMs: o?.timeoutMs })
      if (prompt.includes("setting up an autonomous experiment loop")) {
        return { metricValue: 10, guardPass: true, hypothesis: "baseline" }
      }
      if (prompt.includes("ONE iteration of an autonomous experiment loop")) {
        return { metricValue: opts.metric ?? 9, guardPass: true, hypothesis: "h", error: null }
      }
      if (prompt.includes("independent auditor")) {
        if (opts.audit !== undefined) return opts.audit
        return { clean: true, findings: "" }
      }
      if (prompt.includes("Write /ws/REPORT.md")) {
        if (opts.report !== undefined) return opts.report
        if (opts.reportWrites !== false) files.set(`${dir}/REPORT.md`, "# report\n")
        return "done"
      }
      if (prompt.includes("the last trial commit failed its gate") && opts.undo !== undefined) return opts.undo
      return { ok: true }
    },
  }
  const run = evalScript(SOURCE, hooks as never, {
    args: { dir, goal: "g", metric: "m", evalCmd: "echo 1", editable: "a.py", maxIters: 1 },
  })
  return { run, files, calls }
}

describe("research-experiment audit and report fail closed", () => {
  test("a null auditor fails the run", async () => {
    const { run } = makeRun({ audit: null })
    await expect(run).rejects.toThrow(/failed at Audit: auditor returned no result/)
  })

  test("a null report agent fails the run", async () => {
    const { run } = makeRun({ report: null })
    await expect(run).rejects.toThrow(/failed at Report: report agent returned no result/)
  })

  test("a report agent that writes no REPORT.md fails the run", async () => {
    const { run } = makeRun({ reportWrites: false })
    await expect(run).rejects.toThrow(/failed at Report: REPORT\.md not created/)
  })

  test("a failed trial that could not be undone stops the run", async () => {
    const { run } = makeRun({ metric: 11, undo: null })
    await expect(run).rejects.toThrow(/failed at iteration 1: the step that undoes the failed trial returned no result/)
  })

  test("a failed trial that was undone goes on", async () => {
    expect(((await makeRun({ metric: 11 }).run) as Record<string, unknown>).best).toBe(10)
  })

  test("the prompts name a skill that is shipped", () => {
    const names = [...RAW.matchAll(/"?([a-z-]+)"?(?:'s scripts| skill)/g)].map((m) => m[1]).filter((n) => n.includes("research"))
    expect(names.length).toBeGreaterThan(0)
    for (const name of new Set(names))
      expect(existsSync(join(import.meta.dir, "../../skill/src/builtin/.bundle", name!, "SKILL.md"))).toBe(true)
  })

  test("a complete run returns only after audit and report exist", async () => {
    const { run, files, calls } = makeRun()
    const result = (await run) as Record<string, unknown>
    expect(result.auditClean).toBe(true)
    expect(result.report).toBe("/ws/REPORT.md")
    expect(files.has("/ws/REPORT.md")).toBe(true)
    for (const call of calls) {
      expect(typeof call.timeoutMs).toBe("number")
      expect(call.timeoutMs).toBeGreaterThan(0)
      expect(call.timeoutMs).toBeLessThanOrEqual(12 * 60 * 60 * 1000)
    }
  })
})
