import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

// UW-4 guard. Same rules as reports/0.1.7/uwc-scripts/count-i18n-keys.ts:
// a key is alive only if it is a string literal in the TUI source or tests, or
// one of the known composers can produce it. Add a key here only when it is
// deliberately staged for a feature that has not landed.
const ALLOWLIST: string[] = []

// Command titles that ship as translations instead of the literal `title:` in
// the command list. The palette prefers these keys (command-palette.tsx:96-102),
// so losing them is a visible localization regression even though the command
// still runs with its English title. `session.ask` also ships a description.
const REQUIRED = [
  "messages.copy",
  "session.ask",
  "session.compact",
  "session.copy",
  "session.export",
  "session.first",
  "session.fork",
  "session.last",
  "session.parent",
  "session.redo",
  "session.rename",
  "session.timeline",
  "session.undo",
].flatMap((name) => [
  `tui.command.${name}.title`,
  ...(name === "session.ask" ? [`tui.command.${name}.description`] : []),
])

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

function dictKeysOf(file: string) {
  return [...readFileSync(join(i18n, file), "utf8").matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1])
}

function deadKeys() {
  const keys = [...new Set([...DICT_FILES].flatMap(dictKeysOf))].sort()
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
  // TuiCommand arrays (session/index.tsx:575) are registered as
  // `name: command.value`; their values are palette names too
  // (command-shim.ts:52 does the same for legacy plugins).
  for (const block of prod.matchAll(/\bconst\s+\w*[Cc]ommand\w*\s*=\s*createMemo\(\(\)\s*=>\s*\[([\s\S]*?)\n\s*\]\)/g)) {
    if (!/\bkeybind:/.test(block[1])) continue
    for (const match of block[1].matchAll(/\bvalue:\s*"([A-Za-z0-9_.:-]+)"/g)) {
      alive.add(`tui.command.${match[1]}.title`)
      alive.add(`tui.command.${match[1]}.description`)
    }
  }
  // `name: CONST.KEY` registrations (which-key) resolve through a same-file
  // constant object with string values.
  const constStrings = new Map<string, string>()
  for (const obj of prod.matchAll(/\bconst\s+([A-Za-z0-9_]+)\s*=\s*\{([\s\S]*?)\n\}/g)) {
    for (const prop of obj[2].matchAll(/([A-Za-z0-9_]+)\s*:\s*"([A-Za-z0-9_.:-]+)"/g)) {
      constStrings.set(`${obj[1]}.${prop[1]}`, prop[2])
    }
  }
  for (const match of prod.matchAll(/\bname:\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/g)) {
    const value = constStrings.get(`${match[1]}.${match[2]}`)
    if (!value) continue
    alive.add(`tui.command.${value}.title`)
    alive.add(`tui.command.${value}.description`)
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
  return { dead: keys.filter((key) => PREFIX.test(key) && !alive.has(key)), en: new Set(dictKeysOf("en.ts")) }
}

describe("i18n dead keys", () => {
  test("no dead key is shipped outside the allowlist", () => {
    expect(deadKeys().dead).toEqual(ALLOWLIST)
  })

  test("the allowlist has no stale entry", () => {
    const dead = new Set(deadKeys().dead)
    for (const key of ALLOWLIST) expect(dead.has(key)).toBe(true)
  })

  test("value-registered command translations are present", () => {
    const en = deadKeys().en
    for (const key of REQUIRED) expect(en.has(key)).toBe(true)
  })
})
