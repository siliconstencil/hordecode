import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

// A file that exists under the same name in core and in this package was often two bodies of one feature: a fix to
// the one the app does not run changed nothing. A same-named file must be a re-export, a contract, or listed below.
const packages = path.resolve(import.meta.dir, "../../..")

// Upstream's V2 line, which the app cannot run (server.ts mounts SessionExecution.closedNode), and pairs that only
// share a name. Remove an entry when its pair is gone; do not add one for a feature the app runs.
const V2_LINE = new Set([
  "config/agent.ts",
  "config/command.ts",
  "config/plugin.ts",
  "session/message-v2.ts",
  "session/revert.ts",
  "session/schema.ts",
  "session/todo.ts",
  "tool/bash-interactive.ts",
  "tool/edit.ts",
  "tool/glob.ts",
  "tool/grep.ts",
  "tool/question.ts",
  "tool/read-state.ts",
  "tool/read.ts",
  "tool/registry.ts",
  "tool/schema.ts",
  "tool/shell-wrap.ts",
  "tool/skill.ts",
  "tool/tool.ts",
  "tool/webfetch.ts",
  "tool/websearch.ts",
  "tool/write.ts",
])

const files = (dir: string) =>
  [...new Bun.Glob("**/*.ts").scanSync(dir)].filter((file) => !file.endsWith(".d.ts") && !file.includes(".test."))

const read = (file: string) => fs.readFileSync(path.join(packages, file), "utf8")
const isContract = (text: string) => /class Service extends Context\.Service/.test(text) && !/\bLayer\./.test(text)

function pairs() {
  const core = new Set(files(path.join(packages, "core/src")))
  return files(path.join(packages, "opencode/src"))
    .filter((file) => core.has(file))
    .filter((file) => !read(`opencode/src/${file}`).includes(`@opencode-ai/core/${file.replace(/(\/index)?\.ts$/, "")}`))
    .filter((file) => !isContract(read(`core/src/${file}`)))
    .sort()
}

test("no feature has a second body in core", () => {
  expect(pairs()).toEqual([...V2_LINE].sort())
})

test("a service tag of core has at most one body in the shared packages", () => {
  const tags = new Map<string, string[]>()
  for (const name of ["core", "agent", "supervisor", "workflow", "inbox", "memory", "task", "cron", "opencode"]) {
    const src = path.join(packages, name, "src")
    if (!fs.existsSync(src)) continue
    for (const file of files(src)) {
      const text = read(`${name}/src/${file}`)
      if (!/\bLayer\.(effect|succeed|scoped)\(\s*Service\b/.test(text)) continue
      for (const [, tag] of text.matchAll(/class Service extends Context\.Service<Service, \w+>\(\)\("([^"]+)"\)/g))
        tags.set(tag, [...(tags.get(tag) ?? []), `${name}/src/${file}`])
    }
  }
  expect(tags.size).toBeGreaterThan(40)
  expect([...tags].filter(([, where]) => where.length > 1)).toEqual([])
})

// tsc accepts a side-effect import of a file that does not exist; the build then fails or drops it.
test("every side-effect import points at a file", () => {
  const missing: string[] = []
  let seen = 0
  for (const name of fs.readdirSync(packages)) {
    const src = path.join(packages, name, "src")
    if (!fs.existsSync(src)) continue
    for (const file of [...new Bun.Glob("**/*.{ts,tsx}").scanSync(src)].filter((item) => !item.endsWith(".d.ts"))) {
      const from = path.dirname(path.join(src, file))
      for (const [, target] of read(`${name}/src/${file}`).matchAll(/^import\s+["']([^"']+)["']/gm)) {
        seen++
        const wanted = target.startsWith("@/") ? path.join(src, target.slice(2)) : target
        try {
          Bun.resolveSync(wanted, from)
        } catch {
          missing.push(`${name}/src/${file}: ${target}`)
        }
      }
    }
  }
  expect(seen).toBeGreaterThan(10)
  expect(missing).toEqual([])
})
