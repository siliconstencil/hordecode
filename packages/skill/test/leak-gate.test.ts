import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

// Shipped text must make sense for any user: no internal tool, internal path or retired
// internal codename. This gate scans non-test sources and bundles under
// packages/ (hidden .bundle directories included).
const PACKAGES = path.resolve(import.meta.dir, "../..")
const LEAK = /\b(aurelius|limina|res-lab|dev-lab|hordecode-lab|graphify|codebase-memory)\b/i
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "test", "__tests__"])
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|mdx|txt|yaml|yml|toml|sh|bash|html|htm|css|scss|sass|svg|xml|py|rs|go|java|kt|kts|swift|lua|sql|graphql|gql|proto|ini|cfg|conf|properties|vue|svelte|astro|php|rb|cs|cpp|cc|c|h|hpp)$/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : files(path.join(dir, entry.name))
    if (!entry.isFile() || !TEXT.test(entry.name) || /\.(test|spec)\.[^.]+$/.test(entry.name)) return []
    return [path.join(dir, entry.name)]
  })
}

test("no lab name leaks into shipped sources or bundles", () => {
  const leaks: string[] = []
  for (const file of files(PACKAGES)) {
    const lines = fs.readFileSync(file, "utf8").split("\n")
    lines.forEach((line, index) => {
      if (LEAK.test(line)) leaks.push(`${path.relative(PACKAGES, file)}:${index + 1}: ${line.trim()}`)
    })
  }
  expect(leaks).toEqual([])
})

// Internal traces that are not names: a frozen calendar window ("2026 Q2/Q3") goes stale for every
// user, internal-voice phrases and internal report citations mean nothing to a reader, and a
// personal path never belongs in shipped text.
const LAB_TRACE = /\b20\d\d Q[1-4]\/Q[1-4]\b|\blab differentiator\b|distill-report\.md §|\/home\/hank\b|Desktop\/developer/i

test("no lab trace (frozen date window, lab phrase, lab report, personal path) in shipped text", () => {
  const leaks: string[] = []
  for (const file of files(PACKAGES)) {
    const lines = fs.readFileSync(file, "utf8").split("\n")
    lines.forEach((line, index) => {
      if (LAB_TRACE.test(line)) leaks.push(`${path.relative(PACKAGES, file)}:${index + 1}: ${line.trim()}`)
    })
  }
  expect(leaks).toEqual([])
})
