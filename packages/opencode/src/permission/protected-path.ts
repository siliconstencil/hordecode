import fs from "fs"
import os from "os"
import path from "path"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import type * as Tool from "@/tool/tool"
import { PathCase } from "@opencode-ai/core/util/path-case"

// Credential files no tool may read or write. Resolved on every call because
// Global.Path.data follows HORDECODE_HOME, which tests and embedders change at runtime.
export const PERMISSION = "protected_path"
// A shell word whose variables cannot be resolved but whose literal part can still name a protected
// file. Asked under its own permission, which a wildcard allow does not answer (core permission/forced-ask.ts).
export const UNRESOLVED = "protected_path_unresolved"

export function files() {
  return [path.join(Global.Path.data, "auth.json"), path.join(Global.Path.data, "mcp-auth.json")]
}

const fold = PathCase.fold

function real(p: string) {
  try {
    return fs.realpathSync(p)
  } catch {
    // A write target may not exist yet; resolve its directory instead.
    try {
      return path.join(fs.realpathSync(path.dirname(p)), path.basename(p))
    } catch {
      return undefined
    }
  }
}

function inode(p: string) {
  try {
    const st = fs.statSync(p)
    return st.isFile() ? `${st.dev}:${st.ino}` : undefined
  } catch {
    return undefined
  }
}

// The protected file the target names, through its literal path, a symlink chain or a hard link.
export function match(target: string): string | undefined {
  const full = path.resolve(target)
  const names = new Set([fold(full), ...[real(full)].filter((p): p is string => !!p).map(fold)])
  const id = inode(full)
  for (const file of files()) {
    const candidates = [file, real(file)].filter((p): p is string => !!p).map(fold)
    if (candidates.some((p) => names.has(p))) return file
    if (id && id === inode(file)) return file
  }
  return undefined
}

function unquote(text: string) {
  const first = text[0]
  if (text.length >= 2 && (first === "'" || first === '"') && text[text.length - 1] === first) return text.slice(1, -1)
  return text
}

// Marks a part of a word that could not be resolved.
const HOLE = "\u0000"

function envValue(key: string) {
  if (process.platform !== "win32") return process.env[key]
  const name = Object.keys(process.env).find((item) => item.toLowerCase() === key.toLowerCase())
  return name ? process.env[name] : undefined
}

function variable(key: string) {
  const value = envValue(key)
  if (value) return value
  const name = key.toUpperCase()
  if (name === "HOME" || name === "USERPROFILE") return home()
  return HOLE
}

// The home directory as the shell sees it (PowerShell `~` is USERPROFILE on Windows).
function home() {
  const env = process.platform === "win32" ? envValue("USERPROFILE") || envValue("HOME") : process.env["HOME"]
  return env || os.homedir()
}

// Expands the variable and home forms of bash, PowerShell and cmd: `$X`, `${X}`, `$env:X`, `${env:X}`,
// `%X%`, `~`, `~/` and `~\`. A part that cannot be resolved stays marked with HOLE.
export function expandWord(word: string, opts: { ps?: boolean } = {}) {
  let text = unquote(word.trim())
  if (text.startsWith("-") && text.includes("=")) text = text.slice(text.indexOf("=") + 1)
  else if (opts.ps && /^-\w+:./.test(text)) text = text.slice(text.indexOf(":") + 1)
  text = unquote(text)
  if (opts.ps) text = text.replace(/`(.)/g, "$1")
  text = text
    .replace(/\$\(.*?\)|`[^`]*`/g, HOLE)
    // Hordecode G7: special parameters $? $# $$ $! $- expand to a status, count, pid or flag string,
    // never to a path; left as HOLE, `$?` kept a literal "?" that matched any protected file name.
    .replace(/\$\{[?#$!-]\}|\$[?#$!-]/g, "0")
    .replace(/\$\{env:([^}]+)\}/gi, (_, key: string) => variable(key))
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (_, key: string) => variable(key))
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (_, a: string | undefined, b: string | undefined) => variable(a ?? b ?? ""))
    .replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (_, key: string) => variable(key))
    .replace(/\$/g, HOLE)
  if (text === "~") text = home()
  else if (text.startsWith("~/") || text.startsWith("~\\")) text = path.join(home(), text.slice(2))
  return text
}

// Whether a shell word expands to a path that cannot be pinned down statically (an unset variable,
// a command substitution, a bare `$`).
export function unresolvable(word: string, opts: { ps?: boolean } = {}) {
  return expandWord(word, opts).includes(HOLE)
}

const names = () => files().map((file) => path.basename(file).toLowerCase())

function matchFull(text: string, cwd: string) {
  const full = path.resolve(cwd, text)
  if (!/[?*[{]/.test(full)) return match(full)
  const glob = new Bun.Glob(fold(full))
  return files().find((file) => [file, real(file)].some((p) => !!p && glob.match(fold(p))))
}

export type WordMatch = { file?: string; unresolved?: string }

// What one shell word can name: a protected file it resolves to, or (`unresolved`) a protected file
// its literal part can still name while a variable or substitution in it cannot be resolved. A bare
// unresolved word (`$f`) counts only when `command` names a protected file elsewhere.
export function classifyWord(word: string, cwd: string, opts: { ps?: boolean; command?: string } = {}): WordMatch {
  const text = expandWord(word, opts)
  if (!text) return {}
  if (opts.ps && /^\$null$/i.test(unquote(word.trim()))) return {}
  const spellings = text.includes("\\") && process.platform !== "win32" ? [text, text.replaceAll("\\", "/")] : [text]
  if (!text.includes(HOLE)) {
    for (const item of spellings) {
      const file = matchFull(item, cwd)
      if (file) return { file }
    }
    return {}
  }
  const last = text.split(/[\\/]/).pop() ?? ""
  const literal = last.split(HOLE).filter(Boolean)
  const all = files()
  if (literal.length === 0) {
    const named = opts.command?.toLowerCase()
    const file = named ? all.find((f) => named.includes(path.basename(f).toLowerCase())) : undefined
    return file ? { unresolved: file } : {}
  }
  const pattern = new RegExp(
    "^" +
      last
        .split(HOLE)
        .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, "."))
        .join(".*") +
      "$",
    "i",
  )
  const hit = names().findIndex((name) => pattern.test(name))
  return hit >= 0 ? { unresolved: all[hit] } : {}
}

// The protected file one shell word resolves to. See classifyWord for words that do not resolve.
export function matchWord(word: string, cwd: string, opts: { ps?: boolean } = {}): string | undefined {
  return classifyWord(word, cwd, opts).file
}

// Last-applied rules, so no user, session or agent allow can relax them.
export function ruleset(): PermissionV1.Rule[] {
  return files().flatMap((file) =>
    [file, real(file)]
      .filter((p, i, all): p is string => !!p && all.indexOf(p) === i)
      .map((pattern) => ({ permission: PERMISSION, pattern, action: "deny" as const })),
  )
}

export const assert = Effect.fn("ProtectedPath.assert")(function* (
  ctx: Tool.Context,
  targets: Iterable<string>,
  unresolved: Iterable<string> = [],
  command?: string,
) {
  const hits = new Set<string>()
  for (const target of targets) {
    const file = match(target)
    if (file) hits.add(file)
  }
  const open = Array.from(new Set(unresolved)).filter((file) => !hits.has(file))
  if (open.length > 0) {
    // The word could not be resolved, so the file it names is not known: ask, never allow silently.
    yield* ctx.ask({ permission: UNRESOLVED, patterns: open, always: [], metadata: { filepaths: open, ...(command ? { command } : {}) } })
  }
  if (hits.size === 0) return
  yield* ctx.ask({
    permission: PERMISSION,
    patterns: Array.from(hits),
    always: [],
    metadata: { filepaths: Array.from(hits) },
  })
})

export * as ProtectedPath from "./protected-path"
