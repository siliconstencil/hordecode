import { createHash } from "crypto"
import { readdirSync, readFileSync, realpathSync } from "fs"
import path from "path"
import { parse } from "jsonc-parser"
import { listGatedSync, listTrustedSync } from "@opencode-ai/project/workspace-trust"
import { ConfigUntrusted } from "./untrusted"
import { PathCase } from "../util/path-case"

// Hordecode-own: what a project asks for that only a trusted project gets. The trust prompt lists these names, and a
// trust record remembers their fingerprints so that a key added later is asked about again (opencode 1.19.6 has no
// project trust; direnv re-asks on a content change).

export type Item = { readonly key: string; readonly fingerprint: string }

const CONFIG_DIRS = ["", ".hordecode", ".opencode"]
const CONFIG_FILES = ["hordecode.json", "hordecode.jsonc", "opencode.json", "opencode.jsonc"]
const CODE_DIRS = ["plugin", "plugins", "tool", "tools", "command", "commands", "agent", "agents", "mode", "modes", "workflow", "workflows"]
type Json = Record<string, unknown>

const record = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)

function read(file: string) {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return
  }
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value) ?? "").digest("hex").slice(0, 16)

function configItems(text: string): [string, unknown][] {
  const raw: unknown = parse(text, [], { allowTrailingComma: true })
  if (!record(raw)) return []
  const items: [string, unknown][] = [...text.matchAll(/\{(env|file):[^}]+\}/g)].map((match) => [match[0], match[0]])
  const clean = "providers" in raw || "permissions" in raw ? ConfigUntrusted.sanitizeV2(raw) : ConfigUntrusted.sanitize(raw)
  for (const name of clean.dropped.map((item) => item.replace(/^\./, ""))) {
    if (name === "mcp" && record(raw.mcp)) {
      for (const [server, entry] of Object.entries(raw.mcp)) items.push([`mcp.${server}`, entry])
      continue
    }
    items.push([name, name.split(".").reduce<unknown>((value, key) => (record(value) ? value[key] : value), raw)])
  }
  // Keys that are merged for an untrusted project but whose code is refused where it would run.
  for (const key of ["plugin", "lsp", "formatter", "shell"]) {
    const value = raw[key]
    if (value === undefined || typeof value === "boolean" || (record(value) && Object.keys(value).length === 0)) continue
    if (Array.isArray(value) && value.length === 0) continue
    items.push([key, value])
  }
  if (record(raw.command))
    for (const [name, entry] of Object.entries(raw.command))
      if (record(entry) && /!`[^`]+`/.test(String(entry.template ?? ""))) items.push([`command.${name}`, entry])
  return items
}

function codeFiles(directory: string, relative: string): [string, unknown][] {
  try {
    return readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap((entry) => {
      const next = path.join(relative, entry.name)
      if (entry.name === "node_modules") return []
      if (entry.isDirectory()) return codeFiles(directory, next)
      return [[next, next] as [string, unknown]]
    })
  } catch {
    return []
  }
}

/** The gated settings of the project directories given, named relative to the first. */
export function gatedItems(root: string, ...more: string[]): Item[] {
  const items = [root, ...more].flatMap((directory) => {
    const found: [string, unknown][] = []
    for (const sub of CONFIG_DIRS) {
      for (const name of CONFIG_FILES) {
        const text = read(path.join(directory, sub, name))
        if (text !== undefined) found.push(...configItems(text))
      }
      for (const name of ["tui.json", "tui.jsonc"]) {
        const text = read(path.join(directory, sub, name))
        const raw: unknown = text === undefined ? undefined : parse(text, [], { allowTrailingComma: true })
        if (record(raw) && Array.isArray(raw.plugin) && raw.plugin.length) found.push(["tui.plugin", raw.plugin])
      }
      if (sub) for (const dir of CODE_DIRS) found.push(...codeFiles(directory, path.join(sub, dir)))
    }
    const claude: unknown = parse(read(path.join(directory, ".claude.json")) ?? "null")
    if (record(claude) && record(claude.mcpServers))
      for (const [server, entry] of Object.entries(claude.mcpServers)) found.push([`mcp.${server} (.claude.json)`, entry])
    const prefix = path.relative(root, directory)
    return found.map(([key, value]) => ({ key: prefix ? `${prefix}: ${key}` : key, fingerprint: `${key}=${hash(value)}` }))
  })
  return [...new Map(items.map((item) => [item.fingerprint, item])).values()]
}

/** Whether nothing gated has appeared or changed since the user trusted `root`; an older record has no list. */
// The store entry for `root`, folding case on Windows and macOS (util/path-case.ts).
function recordedFor(gated: Record<string, string[]>, root: string) {
  if (gated[root]) return gated[root]
  const key = Object.keys(gated).find((item) => PathCase.equal(item, root))
  return key === undefined ? undefined : gated[key]
}

export function unchangedSinceTrust(root: string) {
  const recorded = recordedFor(listGatedSync(), root)
  if (!recorded) return true
  const known = new Set(recorded)
  return gatedItems(root).every((item) => known.has(item.fingerprint))
}

const TTL_MS = 1_000
const cache = new Map<string, { readonly value: boolean; readonly at: number; readonly recorded: string }>()

/** The trusted roots whose gated settings are still the ones the user saw. */
export function trustedRoots() {
  const gated = listGatedSync()
  return listTrustedSync().filter((root) => {
    const recorded = recordedFor(gated, root)?.join() ?? ""
    const hit = cache.get(root)
    if (hit && hit.recorded === recorded && Date.now() - hit.at < TTL_MS) return hit.value
    const value = unchangedSinceTrust(root)
    cache.set(root, { value, at: Date.now(), recorded })
    return value
  })
}

export function _resetTrustedRoots() {
  cache.clear()
}

/** The real path of `directory`, as the trust store keys it. */
export function storeKey(directory: string) {
  try {
    return realpathSync(path.resolve(directory))
  } catch {
    return path.resolve(directory)
  }
}
