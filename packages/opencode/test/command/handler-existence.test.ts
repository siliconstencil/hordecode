import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { Command } from "@/command"
import { Effect } from "effect"
import { makeCommandLayerTest } from "./shared"

// G3: every built-in the slash/palette surface advertises has a consumer beyond
// the registration in command/index.ts. A Default entry with no branch and no
// generic template would be a listed command that does nothing (defect D).
const it = makeCommandLayerTest("/tmp/test-command-handlers")

const BUILTIN = ["contract", "deep-research", "distill", "dream", "goal", "init", "loops", "rebuild", "review"] as const

// Commands with a dedicated branch outside command/index.ts. Template-only
// commands are consumed by the generic prompt path (their template is the
// action), so they are listed separately rather than exempted silently.
const BRANCH = {
  init: /Command\.Default\.INIT/,
  dream: /command === "dream"/,
  distill: /command === "distill"/,
  goal: /Command\.Default\.GOAL/,
  contract: /Command\.Default\.CONTRACT/,
  rebuild: /Command\.Default\.REBUILD/,
} as const
const TEMPLATE_ONLY = new Set(["review", "deep-research", "loops"])

function sourceText() {
  const src = join(import.meta.dir, "../../src")
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry) && !full.endsWith("/command/index.ts")) files.push(full)
    }
  }
  walk(src)
  return files.map((file) => readFileSync(file, "utf8")).join("\n")
}

describe("G3 built-in command handlers", () => {
  test("the built-in list matches the gate inventory", () => {
    expect(Object.values(Command.Default).sort()).toEqual([...BUILTIN].sort())
  })

  test("every built-in is either branched or template-only", () => {
    const src = sourceText()
    for (const name of BUILTIN) {
      if (TEMPLATE_ONLY.has(name)) continue
      const pattern = BRANCH[name as keyof typeof BRANCH]
      expect(pattern, `${name} has no handler class`).toBeDefined()
      expect(pattern.test(src), `${name} has no consumer outside command/index.ts`).toBe(true)
    }
  })

  it.effect("every built-in resolves with a runnable template", () =>
    Effect.gen(function* () {
      const registry = yield* Command.Service
      for (const name of BUILTIN) {
        const cmd = yield* registry.get(name)
        expect(cmd, `${name} is advertised but not registered`).toBeDefined()
        const template = yield* Effect.promise(async () => cmd!.template)
        expect(typeof template, `${name} template is not a string`).toBe("string")
        expect((template as string).trim().length, `${name} template is empty`).toBeGreaterThan(0)
      }
    }),
  )
})
