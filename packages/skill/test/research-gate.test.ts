import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"

const scripts = path.join(import.meta.dir, "../src/research/.bundle/research/scripts")
const work = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "research-gate-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const server = Bun.serve({
  port: 0,
  fetch(req) {
    if (new URL(req.url).pathname === "/ok") return new Response("Adoption reached 42 percent in 2026.", { status: 200 })
    return new Response("missing", { status: 404 })
  },
})
const citeUrl = `http://127.0.0.1:${server.port}/ok`
afterAll(() => server.stop(true))

const gatherEvidence = (url = citeUrl) =>
  [
    "# Gather",
    "## Tooling Preamble",
    "read-only",
    "## Evidence Records (Gate A)",
    "### [F1] Adoption reached 42 percent in 2026.",
    `- source: ${url}`,
    "- quote: \"Adoption reached 42 percent in 2026.\"",
    "- support: PASS",
    "- method: exact",
  ].join("\n") + "\n"

const sh = async (script: string, ...args: string[]) => {
  const proc = Bun.spawn(["bash", path.join(scripts, script), ...args], { cwd: work, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out: out.trim(), err: err.trim(), code }
}

const run = (id: string, files: Record<string, string>) => {
  const dir = path.join(work, "findings", id)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
}

const manifest = (drop?: string) =>
  [
    "run_id: t",
    "intent: why",
    "brief: findings/t/brief.md",
    "execution_mode: delegate",
    "execution_reason: two independent branches",
    "max_subagents: 2",
    "agents:",
    "  gather: 2",
    "subtopics:",
    '  - "a"',
    "budgets:",
    ...["SCOPE", "GATHER", "VERIFY", "FILTER", "SYNTHESIZE", "DECIDE", "EVAL"].map((p) => `  ${p}: 5min / 5K tokens`),
    "gates:",
    ...["SCOPE", "GATHER", "VERIFY", "FILTER", "SYNTHESIZE", "DECIDE", "EVAL"].map((p) => `  ${p}: ${p.toLowerCase()} gate`),
  ]
    .filter((line) => !(drop && line.startsWith(`${drop}:`)))
    .join("\n")

describe("research gate: the plan phase", () => {
  test("a run with a complete manifest passes the plan gate", async () => {
    run("plan-ok", { "plan.evidence": "plan: manifest written\n", "manifest.yaml": manifest() })
    const result = await sh("research-gate.sh", "plan-ok", "plan")
    expect(result.code).toBe(0)
    expect(result.out).toContain("PASS")
  })

  test("a missing or empty manifest fails it", async () => {
    run("plan-none", { "plan.evidence": "plan: nothing yet\n" })
    expect((await sh("research-gate.sh", "plan-none", "plan")).code).toBe(1)
    run("plan-empty", { "plan.evidence": "x\n", "manifest.yaml": "" })
    expect((await sh("research-gate.sh", "plan-empty", "plan")).code).toBe(1)
  })

  test("a manifest missing one of run_id, agents, budgets or gates fails and names the key", async () => {
    for (const key of ["run_id", "agents", "budgets", "gates"]) {
      run(`plan-no-${key}`, { "plan.evidence": "x\n", "manifest.yaml": manifest(key) })
      const result = await sh("research-gate.sh", `plan-no-${key}`, "plan")
      expect(result.code).toBe(1)
      expect(result.err).toContain(`'${key}:'`)
    }
  })

  test("a manifest missing the execution declaration fails and names the key", async () => {
    for (const key of ["execution_mode", "execution_reason", "max_subagents"]) {
      run(`plan-no-${key}`, { "plan.evidence": "x\n", "manifest.yaml": manifest(key) })
      const result = await sh("research-gate.sh", `plan-no-${key}`, "plan")
      expect(result.code).toBe(1)
      expect(result.err).toContain(`'${key}:'`)
    }
  })

  test("the declaration must match the mode's subagent cap", async () => {
    const cases: Array<[string, string, string, number]> = [
      ["plan-inline-ok", "inline", "0", 0],
      ["plan-inline-cap", "inline", "1", 1],
      ["plan-delegate-zero", "delegate", "0", 1],
      ["plan-delegate-high", "delegate", "6", 1],
      ["plan-delegate-ok", "delegate", "3", 0],
      ["plan-mode-bad", "both", "1", 1],
    ]
    for (const [id, mode, max, code] of cases) {
      const text = manifest()
        .replace("execution_mode: delegate", `execution_mode: ${mode}`)
        .replace("max_subagents: 2", `max_subagents: ${max}`)
      run(id, { "plan.evidence": "x\n", "manifest.yaml": text })
      expect((await sh("research-gate.sh", id, "plan")).code).toBe(code)
    }
  })

  test("an unknown phase is still rejected and the error lists plan", async () => {
    run("plan-unknown", { "x.evidence": "x\n" })
    const result = await sh("research-gate.sh", "plan-unknown", "nonsense")
    expect(result.code).toBe(2)
    expect(result.err).toContain("plan")
  })
})

describe("research gate: the other phases keep working", () => {
  test("scope, gather and decide pass with minimal valid evidence", async () => {
    run("others", {
      "scope.evidence": "# Scope\nresearch question: what is X\nscope boundary: only X\n",
      "gather.evidence": gatherEvidence(),
      "decide.evidence": "# Decide\nADOPT because the evidence agrees\n",
    })
    for (const phase of ["scope", "gather", "decide"]) expect((await sh("research-gate.sh", "others", phase)).code).toBe(0)
  })

  test("gather fails on a keyword-only evidence file with no citation records", async () => {
    run("gather-kw", {
      "gather.evidence": "# Gather\n## Tooling Preamble\nread-only\nsource: https://example.com/a high\n",
    })
    const result = await sh("research-gate.sh", "gather-kw", "gather")
    expect(result.code).toBe(1)
    expect(result.out).toContain("Citation gate: FAIL")
  })

  test("gather fails on a dead source URL", async () => {
    run("gather-dead", { "gather.evidence": gatherEvidence(`http://127.0.0.1:${server.port}/dead`) })
    expect((await sh("research-gate.sh", "gather-dead", "gather")).code).toBe(1)
  })

  test("synthesize fails when a report citation is unsupported", async () => {
    run("synth-bad", {
      "synthesize.evidence": "# Synthesize\ncitation audit run\n",
      "gather.evidence": gatherEvidence(),
      "report.md": `# Report\n\nAdoption reached 57 percent in 2026 [1].\n\n## Sources\n\n1. Study — ${citeUrl}\n`,
    })
    const result = await sh("research-gate.sh", "synth-bad", "synthesize")
    expect(result.code).toBe(1)
    expect(result.err).toContain("Gate B")
  })

  test("synthesize passes when every marker resolves and is supported", async () => {
    run("synth-ok", {
      "synthesize.evidence": "# Synthesize\ncitation audit run\n",
      "gather.evidence": gatherEvidence(),
      "report.md": `# Report\n\nAdoption reached 42 percent in 2026 [1].\n\n## Sources\n\n1. Study — ${citeUrl}\n`,
    })
    expect((await sh("research-gate.sh", "synth-ok", "synthesize")).code).toBe(0)
  })

  test("a phase without its evidence file fails", async () => {
    run("noevidence", {})
    expect((await sh("research-gate.sh", "noevidence", "verify")).code).toBe(1)
  })
})

describe("research score and aggregate include plan", () => {
  test("plan scores 1.00 for a complete manifest and less for a partial one", async () => {
    run("score-full", { "plan.evidence": "plan\n", "manifest.yaml": manifest() })
    expect((await sh("research-score.sh", "score-full", "plan")).out).toBe("1.00")
    run("score-part", { "plan.evidence": "plan\n", "manifest.yaml": manifest("gates") })
    expect(Number((await sh("research-score.sh", "score-part", "plan")).out)).toBeLessThan(1)
  })

  test("plan score is below 1.00 without the execution declaration", async () => {
    for (const key of ["execution_mode", "execution_reason", "max_subagents"]) {
      run(`score-no-${key}`, { "plan.evidence": "plan\n", "manifest.yaml": manifest(key) })
      expect(Number((await sh("research-score.sh", `score-no-${key}`, "plan")).out)).toBeLessThan(1)
    }
  })

  test("aggregate counts the plan score among eight phases", async () => {
    run("agg", { "plan.evidence": "plan\n", "manifest.yaml": manifest(), "plan.score": "0.9\n", "scope.score": "0.7\n" })
    const result = await sh("research-aggregate.sh", "agg")
    expect(result.out).toContain("phases=2/8")
    expect(result.out).toContain("gate=PASS")
  })
})

// Fixture topics for the Phase 3 requirement and the INDUSTRY-WAIVER.md bypass.
const topic = (name: string, files: Record<string, string>) => {
  const dir = path.join(work, name)
  mkdirSync(dir, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text)
}

const phases1234 = {
  "T-DETAILED-REPORT.md": "# Detailed\n",
  "T-INDUSTRY-EQUIVALENTS.md": "# Industry\n",
  "T-DEEP-DIVE.md": "# Deep dive\n",
  "T-CONCLUSION.md": "# Conclusion\n",
  "T-VALIDATION.md": "# Validation\n",
}

describe("research gate: methodology phases", () => {
  test("a FINAL topic without Phase 3 DEEP-DIVE fails", async () => {
    topic("no-deep", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-INDUSTRY-EQUIVALENTS.md": "# Industry\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
    })
    const result = await sh("research-gate.sh", "--check-methodology", "no-deep", "--final")
    expect(result.code).toBe(1)
    expect(result.out).toContain("DEEP-DIVE")
  })

  test("an INDUSTRY-WAIVER.md with a reason is the only Phase 2 bypass", async () => {
    topic("waived", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-DEEP-DIVE.md": "# Deep dive\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
      "INDUSTRY-WAIVER.md": "# Waiver\nReason: no comparable public work exists.\n",
    })
    const result = await sh("research-gate.sh", "--check-methodology", "waived", "--final")
    expect(result.code).toBe(0)
    expect(result.out).toContain("PASS")
  })

  test("a missing or empty waiver fails Phase 2", async () => {
    topic("no-waiver", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-DEEP-DIVE.md": "# Deep dive\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
    })
    expect((await sh("research-gate.sh", "--check-methodology", "no-waiver", "--final")).code).toBe(1)
    topic("empty-waiver", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-DEEP-DIVE.md": "# Deep dive\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
      "INDUSTRY-WAIVER.md": "",
    })
    expect((await sh("research-gate.sh", "--check-methodology", "empty-waiver", "--final")).code).toBe(1)
    topic("no-reason", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-DEEP-DIVE.md": "# Deep dive\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
      "INDUSTRY-WAIVER.md": "# Waiver\n",
    })
    expect((await sh("research-gate.sh", "--check-methodology", "no-reason", "--final")).code).toBe(1)
  })

  test("the retired allow flag does not bypass Phase 2", async () => {
    topic("flag-bypass", {
      "T-DETAILED-REPORT.md": "# Detailed\n",
      "T-DEEP-DIVE.md": "# Deep dive\n",
      "T-CONCLUSION.md": "# Conclusion\n",
      "T-VALIDATION.md": "# Validation\n",
    })
    const result = await sh("research-gate.sh", "--check-methodology", "flag-bypass", "--final", "--allow-missing-industry-equivalents")
    expect(result.code).toBe(1)
  })
})
