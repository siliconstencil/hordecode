import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import path from "path"

const bundle = path.join(import.meta.dir, "../src/harness/.bundle")
const read = (rel: string) => readFileSync(path.join(bundle, rel), "utf8")

describe("harness skill documents agree with the pipeline contract", () => {
  test("execute skill names the tdd step and the full stage sequence", () => {
    const body = read("execute/SKILL.md")
    expect(body).toContain("harness:tdd")
    expect(body).toContain("harness:worktree")
    expect(body).not.toContain("invoked by report skill")
  })

  test("eval template uses the pipeline run id for filenames and examples", () => {
    const body = read("eval/eval-template.md")
    expect(body).not.toContain("<YYYY-MM-DD>-<pipeline-id>.json")
    expect(body).toContain("<harness-docs>/eval/<run-id>.json")
    expect(body).toContain("<YYYYMMDD>-<HHMMSS>-<random4>")
    expect(body).toContain("20260720-143000-a1b2")
  })

  test("deliberate has a real budget key, needs no MCP, and is wired into report and merge", () => {
    const budgets = read("eval/stage-budgets.conf")
    expect(budgets).toMatch(/^deliberate=3000$/m)
    const deliberate = read("deliberate/SKILL.md")
    expect(deliberate).toContain("No MCP is required")
    expect(deliberate).toContain("stage-budgets.conf")
    expect(read("report/SKILL.md")).toContain("harness:deliberate")
    expect(read("merge/SKILL.md")).toContain("harness:deliberate")
  })
})
