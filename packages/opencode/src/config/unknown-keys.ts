// Fork addition (FORK_ONLY). parse.ts (PARITY) decodes with onExcessProperty "ignore",
// so unknown config keys are dropped silently. This module only detects them so that
// decodeConfig can warn; it never changes what is loaded.
import { SchemaAST } from "effect"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { ConfigAgentV1 } from "@opencode-ai/core/v1/config/agent"
import { ConfigMCPV1 } from "@opencode-ai/core/v1/config/mcp"
import { ConfigProviderV1 } from "@opencode-ai/core/v1/config/provider"
import { sanitize } from "@/mcp/catalog"
import { PERMISSION_NAMES } from "@/permission/names"
import { isRecord } from "@/util/record"

export type UnknownConfigKey = { path: string; suggestion?: string }

type Fields = Record<string, unknown>

// The keys a config section accepts as it is written in the file, with the schema of each. undefined: the section
// takes any name (a record) or is not an object. A union accepts the keys of all its object members.
function fixedFields(ast: SchemaAST.AST): Map<string, SchemaAST.AST[]> | undefined {
  if (SchemaAST.isSuspend(ast)) return fixedFields(ast.thunk())
  if (SchemaAST.isObjects(ast)) {
    if (ast.indexSignatures.length > 0 || ast.propertySignatures.length === 0) return undefined
    return new Map(ast.propertySignatures.map((field) => [String(field.name), [field.type]]))
  }
  return SchemaAST.isUnion(ast) ? mergedFields(ast.types) : undefined
}

function mergedFields(types: readonly SchemaAST.AST[]): Map<string, SchemaAST.AST[]> | undefined {
  const result = new Map<string, SchemaAST.AST[]>()
  for (const member of types) {
    if (!SchemaAST.isObjects(member) && !SchemaAST.isUnion(member) && !SchemaAST.isSuspend(member)) continue
    const fields = fixedFields(member)
    if (!fields) return undefined
    for (const [name, types] of fields) result.set(name, [...(result.get(name) ?? []), ...types])
  }
  return result.size > 0 ? result : undefined
}

const SECTIONS = fixedFields(SchemaAST.toEncoded(ConfigV1.Info.ast)) ?? new Map<string, SchemaAST.AST[]>()
// Checked by their own rules below: names in them are chosen by the user or reach a provider.
const OWN_RULES = new Set(["agent", "mode", "mcp", "provider", "permission"])

// Follows the file into every section with a fixed set of keys, at any depth.
function unknownInSection(prefix: string, value: unknown, types: SchemaAST.AST[]): UnknownConfigKey[] {
  if (!isRecord(value)) return []
  const fields = mergedFields(types)
  if (!fields) return []
  return [
    ...unknown(prefix, value, [...fields.keys()]),
    ...[...fields].flatMap(([name, inner]) => unknownInSection(`${prefix}${name}.`, value[name], inner)),
  ]
}

// The same check for another settings file, given its schema (tui.json).
export function findUnknownKeysOf(schema: { ast: SchemaAST.AST }, value: unknown): UnknownConfigKey[] {
  return unknownInSection("", value, [SchemaAST.toEncoded(schema.ast)])
}

const TOP_KEYS = [...SECTIONS.keys()]

const LOCAL_KEYS = Object.keys(ConfigMCPV1.Local.fields)
const REMOTE_KEYS = Object.keys(ConfigMCPV1.Remote.fields)
const MCP_KEYS = [...new Set([...LOCAL_KEYS, ...REMOTE_KEYS])]
const PROVIDER_KEYS = Object.keys(ConfigProviderV1.Info.fields)
const AGENT_KEYS = [...ConfigAgentV1.KNOWN_KEYS]
const PERMISSION_ALIASES: Record<string, string> = { shell: "bash", delete: "bash_delete", fetch: "webfetch" }

// Optimal string alignment distance (Levenshtein with adjacent transpositions).
function distance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const d: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }
  return d[a.length][b.length]
}

function suggest(key: string, known: string[]): string | undefined {
  let best: string | undefined
  let bestDistance = Infinity
  for (const name of known) {
    const d = distance(key, name)
    if (d < bestDistance) {
      best = name
      bestDistance = d
    }
  }
  if (best === undefined) return undefined
  return bestDistance <= Math.max(1, Math.floor(key.length / 3)) ? best : undefined
}

function unknown(prefix: string, input: Fields, known: string[]): UnknownConfigKey[] {
  const knownSet = new Set(known)
  return Object.keys(input)
    .filter((key) => !knownSet.has(key))
    .map((key) => {
      const suggestion = suggest(key, known)
      return { path: `${prefix}${key}`, ...(suggestion ? { suggestion } : {}) }
    })
}

export function findUnknownConfigKeys(value: unknown): UnknownConfigKey[] {
  if (!isRecord(value)) return []
  const result = unknown("", value, TOP_KEYS)
  for (const [name, types] of SECTIONS)
    if (!OWN_RULES.has(name)) result.push(...unknownInSection(`${name}.`, value[name], types))
  const servers = isRecord(value.mcp) ? Object.keys(value.mcp) : []
  for (const [name, server] of entries(value.mcp)) {
    const known = server.type === "remote" ? REMOTE_KEYS : server.type === "local" ? LOCAL_KEYS : MCP_KEYS
    result.push(...unknown(`mcp.${name}.`, server, known).map(withDisableHint))
  }
  for (const [name, provider] of entries(value.provider))
    result.push(...unknown(`provider.${name}.`, provider, PROVIDER_KEYS))
  result.push(...unknownPermissions("permission.", value.permission, servers))
  for (const [name, agent] of entries(value.agent)) result.push(...findUnknownAgentKeys(`agent.${name}.`, agent, servers))
  return result
}

// An agent passes a key it does not know on to the provider as an option, so only a near miss is reported.
export function findUnknownAgentKeys(prefix: string, agent: Fields, servers: string[] = []): UnknownConfigKey[] {
  return [
    ...unknown(prefix, agent, AGENT_KEYS).filter((key) => key.suggestion !== undefined),
    ...unknownPermissions(`${prefix}permission.`, agent.permission, servers),
  ]
}

// Any name can belong to a plugin or custom tool that is not loaded yet. Reported are only the names that cannot work:
// a near miss of a built-in name, and an MCP tool written with a separator (`server:tool`) instead of `server_tool`.
function unknownPermissions(prefix: string, value: unknown, servers: string[]): UnknownConfigKey[] {
  if (!isRecord(value)) return []
  return Object.keys(value).flatMap((key) => {
    if (PERMISSION_NAMES.includes(key) || key.includes("*") || key.includes("?")) return []
    const bare = key.replace(/^mcp[:/.]/, "")
    const server = servers.find((name) => [":", "/", "."].some((separator) => bare.startsWith(name + separator)))
    if (server) return [{ path: prefix + key, suggestion: `${sanitize(server)}_${sanitize(bare.slice(server.length + 1))}` }]
    if (servers.some((name) => key.startsWith(sanitize(name) + "_"))) return []
    const suggestion = PERMISSION_ALIASES[key] ?? suggest(key, [...PERMISSION_NAMES])
    return suggestion ? [{ path: prefix + key, suggestion }] : []
  })
}

function entries(value: unknown): [string, Fields][] {
  if (!isRecord(value)) return []
  return Object.entries(value).filter((entry): entry is [string, Fields] => isRecord(entry[1]))
}

function withDisableHint(key: UnknownConfigKey): UnknownConfigKey {
  return /\.disabled?$/.test(key.path) ? { ...key, suggestion: "enabled: false" } : key
}

// Per-process record of what decodeConfig found, so `horde debug config` can list it
// without changing the Config service API. Keyed by source and path to avoid repeats.
const registry = new Map<string, UnknownConfigKey & { source: string }>()

export function recordUnknownConfigKeys(source: string, keys: UnknownConfigKey[]) {
  for (const key of keys) registry.set(`${source}\n${key.path}`, { source, ...key })
}

export function warnUnknownConfigKeys(source: string, keys: UnknownConfigKey[]) {
  recordUnknownConfigKeys(source, keys)
  for (const key of keys)
    process.stderr.write(
      `Warning: unknown configuration key "${key.path}" in ${source}${
        key.suggestion === undefined ? "" : ` (did you mean "${key.suggestion}"?)`
      }\n`,
    )
}

export function listUnknownConfigKeys(): (UnknownConfigKey & { source: string })[] {
  return [...registry.values()]
}
