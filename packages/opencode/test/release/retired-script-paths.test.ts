import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

// G4: no shipped prompt, skill bundle, agent file or script points at a retired
// lab script path. The three lab copies under research/pipeline/scripts are
// stale (res-lab research/pipeline/scripts/RETIRED.md); the bundle copies are
// authoritative. A hit here means an instructional surface still teaches the
// old interface (defect E).
const RETIRED_DIR = "research/pipeline/scripts"
const SCRIPT_EXT = /\.(ts|tsx|md|txt|sh|json)$/
const SKIP = new Set(["node_modules", ".git", "test", "fixtures", "fixture", "findings", "archive", "knowledge", "upgrade"])

const here = import.meta.dir
const packages = join(here, "../../..")
const roots = [join(packages, "opencode/src"), join(packages, "skill/src")]
const bundleScripts = join(packages, "skill/src/research/.bundle/research/scripts")

function walk(dir: string, out: string[] = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (SCRIPT_EXT.test(entry)) out.push(full)
  }
  return out
}

describe("G4 retired script paths", () => {
  test("no shipped surface references research/pipeline/scripts", () => {
    const hits: string[] = []
    for (const root of roots) {
      for (const file of walk(root)) {
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((line, index) => {
            if (line.includes(RETIRED_DIR)) hits.push(`${relative(packages, file)}:${index + 1}`)
          })
      }
    }
    expect(hits).toEqual([])
  })

  test("the bundle ships its nine authoritative scripts", () => {
    const scripts = readdirSync(bundleScripts).filter((file) => file.endsWith(".sh")).sort()
    expect(scripts).toEqual([
      "marker-snapshot.sh",
      "research-aggregate.sh",
      "research-budget-check.sh",
      "research-cite.sh",
      "research-distill.sh",
      "research-gate.sh",
      "research-index.sh",
      "research-mode-check.sh",
      "research-score.sh",
    ])
  })
})
