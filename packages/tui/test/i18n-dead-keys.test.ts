import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

// UW-4 guard. Same rules as reports/0.1.7/uwc-scripts/count-i18n-keys.ts:
// a key is alive only if it is a string literal in the TUI source or tests, or
// one of the known composers can produce it. Add a key here only when it is
// deliberately staged for a feature that has not landed.
const ALLOWLIST: string[] = []

const here = import.meta.dir
const tui = join(here, "..")
const src = join(tui, "src")
const i18n = join(src, "i18n")
const skill = join(here, "../../skill/src")
const PREFIX = /^(tui|language|trust|skip_permissions)\./
const KEY_LITERAL = /["'`]((?:tui|language|trust|skip_permissions)\.[A-Za-z0-9_.:-]+)["'`]/g
const DICT_FILES = new Set([
  "ar.ts",
  "br.ts",
  "bs.ts",
  "da.ts",
  "de.ts",
  "en.ts",
  "es.ts",
  "fr.ts",
  "ja.ts",
  "ko.ts",
  "no.ts",
  "pl.ts",
  "ru.ts",
  "th.ts",
  "tr.ts",
  "zh-Hant.ts",
  "zh.ts",
  "zht.ts",
])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

function deadKeys() {
  const keys = [
    ...new Set(
      readdirSync(i18n)
        .filter((file) => DICT_FILES.has(file))
        .flatMap((file) =>
          [...readFileSync(join(i18n, file), "utf8").matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1]),
        ),
    ),
  ].sort()
  const prodFiles = walk(src).filter(
    (file) => !(file.startsWith(i18n + "/") && DICT_FILES.has(file.slice(i18n.length + 1))),
  )
  const allFiles = [...prodFiles, ...walk(here)]
  const prod = prodFiles.map((file) => readFileSync(file, "utf8")).join("\n")
  const all = allFiles.map((file) => readFileSync(file, "utf8")).join("\n")

  const alive = new Set<string>()
  for (const match of all.matchAll(KEY_LITERAL)) alive.add(match[1])
  for (const match of prod.matchAll(/\bname:\s*"([A-Za-z0-9_.:-]+)"/g)) {
    alive.add(`tui.command.${match[1]}.title`)
    alive.add(`tui.command.${match[1]}.description`)
  }
  for (const match of prod.matchAll(/\bcategory:\s*"([A-Za-z]+)"/g)) {
    alive.add(`tui.command.category.${match[1].toLowerCase()}`)
  }
  for (const base of ["builtin", "harness"]) {
    let entries: string[] = []
    try {
      entries = readdirSync(join(skill, base, ".bundle"))
    } catch {
      continue
    }
    for (const entry of entries) {
      const names = base === "harness" ? [entry, `hordecode:${entry}`] : [entry]
      for (const name of names) {
        alive.add(`tui.skill.${name}.description`)
        alive.add(`tui.skill.${name}.slash`)
      }
    }
  }
  return keys.filter((key) => PREFIX.test(key) && !alive.has(key))
}

describe("i18n dead keys", () => {
  test("no dead key is shipped outside the allowlist", () => {
    const dead = deadKeys()
    expect(dead).toEqual(ALLOWLIST)
  })

  test("the allowlist has no stale entry", () => {
    const dead = new Set(deadKeys())
    for (const key of ALLOWLIST) expect(dead.has(key)).toBe(true)
  })
})
