import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"

const bundle = path.join(import.meta.dir, "../src/research/.bundle")
const scripts = path.join(bundle, "research/scripts")
const work = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "research-fixes-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const read = (rel: string) => readFileSync(path.join(bundle, rel), "utf8")

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? files(full) : [full]
  })

const sh = async (script: string, ...args: string[]) => {
  const env = { ...process.env }
  delete env.PATH
  env.PATH = process.env.PATH ?? "/usr/bin:/bin"
  const proc = Bun.spawn(["bash", path.join(scripts, script), ...args], {
    cwd: work,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out: out.trim(), err: err.trim(), code }
}

const runFiles = (id: string, input: Record<string, string>) => {
  const dir = path.join(work, "findings", id)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(input)) writeFileSync(path.join(dir, name), text)
}

describe("research pipeline fixes", () => {
  test("filtered evidence keeps claim-to-source trace instead of deleting claims", () => {
    const text = read("verify/SKILL.md")
    expect(text).toMatch(/\|\s*#\s*\|\s*Claim\s*\|\s*Sources?\s*\|/)
    expect(text.toLowerCase()).not.toContain("keep source + confidence + flags only")
    expect(text).toContain("research-revise-prompt.md")
  })

  test("budget check parses the actual manifest budgets format and enforces its cap", async () => {
    const manifest = [
      "run_id: 2026-07-31-budget-01",
      "agents:",
      "  gather: 2",
      "budgets:",
      "  GATHER: 1min / 1K tokens",
    ].join("\n")
    runFiles("budget-over", { "manifest.yaml": manifest, "gather.evidence": "word ".repeat(1200) })
    const over = await sh("research-budget-check.sh", "budget-over")
    expect(over.code).toBe(1)
    expect(over.err).toContain("OVER BUDGET: gather")

    runFiles("budget-ok", {
      "manifest.yaml": manifest.replace("1min / 1K tokens", "15min / 40K tokens"),
      "gather.evidence": "word ".repeat(1200),
    })
    expect((await sh("research-budget-check.sh", "budget-ok")).code).toBe(0)

    const source = readFileSync(path.join(scripts, "research-budget-check.sh"), "utf8")
    expect(source).not.toContain("python3")
    expect(source).not.toContain("mktemp")
  })

  test("research root skill triages small factual questions before the nine-phase run", () => {
    const text = read("research/SKILL.md")
    expect(text.toLowerCase()).toContain("triage")
    expect(text).toContain("deep-research")
    expect(text.toLowerCase()).toContain("answer directly")
  })

  test("deliberate works without MCP and the evidence template has no lab database preamble", () => {
    const deliberate = read("deliberate/SKILL.md")
    expect(deliberate).toContain("No MCP is required")
    expect(deliberate).not.toContain("Call `sequential-thinking` MCP")
    expect(deliberate).not.toContain("total_thoughts")

    const evidence = read("research/templates/evidence.md")
    expect(evidence).not.toContain("hordecode.db")
    expect(evidence).not.toContain("history_fts")
    expect(evidence).toContain("Bash preamble")
  })

  test("shipped files carry no lab markers or nonportable deps and the lab-only scripts are gone", () => {
    // The three internal-only scripts were removed; none may come back.
    for (const name of ["research-distill.sh", "research-index.sh", "marker-snapshot.sh"])
      expect(existsSync(path.join(scripts, name)), name).toBe(false)
    const forbidden = /HC-22|\bS[1-4]\b|\bRDM\b|\bP2\b|\bF9\b|Section 21|\bMP\b|UYGULA|ERTELE|REDDET|olcum|maliyet|test sonuc/
    for (const file of files(bundle)) {
      const text = readFileSync(file, "utf8")
      expect(text, file).not.toMatch(forbidden)
      expect(text, file).not.toMatch(/research-(distill|index)\.sh|marker-snapshot\.sh/)
      if (file.endsWith(".sh")) {
        expect(text, file).not.toMatch(/\b(bc|mktemp|python3)\b/)
        expect(text, file).not.toContain("grep -P")
      }
    }
  })

  test("keyword-only templates do not pass decide or eval gates", async () => {
    runFiles("decide-template", { "decide.evidence": "# Decide\nADOPT/DEFER/REJECT\n" })
    expect((await sh("research-gate.sh", "decide-template", "decide")).code).toBe(1)

    runFiles("decide-ok", { "decide.evidence": "# Decide\nADOPT because the evidence agrees.\n" })
    expect((await sh("research-gate.sh", "decide-ok", "decide")).code).toBe(0)

    runFiles("eval-template", { "eval.evidence": "# Eval\nmetric: <value>\nscore: <score>\n" })
    expect((await sh("research-gate.sh", "eval-template", "eval")).code).toBe(1)

    runFiles("eval-ok", { "eval.evidence": "# Eval\nmetric: citation recall 0.92\n" })
    expect((await sh("research-gate.sh", "eval-ok", "eval")).code).toBe(0)
  })

  test("validation accepts English measurements and rejects Turkish-only lab keywords", async () => {
    runFiles("validation-tr", { "validation.evidence": "# Validation\nolcum: sure 10 ms\nUYGULA\n" })
    expect((await sh("research-gate.sh", "validation-tr", "validation")).code).toBe(1)

    runFiles("validation-en", { "validation.evidence": "# Validation\nmetric: latency 42 ms\nADOPT\n" })
    expect((await sh("research-gate.sh", "validation-en", "validation")).code).toBe(0)
  })
})
