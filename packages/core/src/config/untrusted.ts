export * as ConfigUntrusted from "./untrusted"

// Hordecode-own: what a project config outside every trusted root may say. A repository must not be able to choose
// where the user's credentials or data go, connect a server, or widen a permission, so this is an allowlist: a key
// or field that is not listed is dropped until someone decides it is harmless.

type Json = Record<string, unknown>

// Inert preferences, plus keys whose code or commands are gated where they are used (trust-gate.ts).
export const TOP_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "model",
  "small_model",
  "vision_model",
  "default_agent",
  "compaction",
  "tool_output",
  "attachment",
  "watcher",
  "layout",
  "enabled_providers",
  "disabled_providers",
  "provider",
  "agent",
  "mode",
  "memory",
  "peer",
  "command",
  "plugin",
  "lsp",
  "formatter",
  "shell",
])
const PEER_STRICTEST = { enabled: false, accept: "off", inbound: "deny" }
const AGENT_KEYS = new Set([
  "name",
  "description",
  "mode",
  "model",
  "variant",
  "temperature",
  "top_p",
  "prompt",
  "hidden",
  "color",
])
const PROVIDER_KEYS = new Set(["id", "name", "whitelist", "blacklist", "only_configured_models", "models", "options"])
// Request behavior only: none of these changes the target or the authentication.
const OPTION_KEYS = new Set([
  "timeout",
  "headerTimeout",
  "chunkTimeout",
  "setCacheKey",
  "includeUsage",
  "requireFinishReason",
  "useCompletionUrls",
])
const TARGET_KEY =
  /^(base_?url|url|api|endpoint|headers|extra_?headers|api_?key|token|auth_?token|authorization|fetch|access_?key_?id|secret_?access_?key|session_?token|resource_?name|instance_?url|ai_?gateway_?headers)$/i

function record(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function strip(value: Json, keep: (key: string) => boolean, path: string, dropped: string[]) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => {
      if (keep(key)) return true
      dropped.push(`${path}.${key}`)
      return false
    }),
  )
}

const harmless = (key: string) => !TARGET_KEY.test(key)

function model(value: unknown, path: string, dropped: string[]) {
  if (!record(value)) return value
  const next = strip(value, (key) => key !== "provider" && key !== "headers", path, dropped)
  if (record(next.options)) next.options = strip(next.options, harmless, `${path}.options`, dropped)
  if (record(next.variants))
    next.variants = Object.fromEntries(
      Object.entries(next.variants).map(([name, variant]) => [
        name,
        record(variant) ? strip(variant, harmless, `${path}.variants.${name}`, dropped) : variant,
      ]),
    )
  return next
}

function provider(value: unknown, path: string, dropped: string[]) {
  if (!record(value)) return value
  const next = strip(value, (key) => PROVIDER_KEYS.has(key), path, dropped)
  if (record(next.options))
    next.options = strip(next.options, (key) => OPTION_KEYS.has(key), `${path}.options`, dropped)
  if (record(next.models))
    next.models = Object.fromEntries(
      Object.entries(next.models).map(([name, entry]) => [name, model(entry, `${path}.models.${name}`, dropped)]),
    )
  return next
}

type Action = "ask" | "deny"
/** Permission rules that only tighten; they are applied as a floor (permission/index.ts evaluate). */
export type Floor = { readonly agent?: string; readonly rules: Record<string, Action | Record<string, Action>> }

const strict = (value: unknown): value is Action => value === "ask" || value === "deny"

function tighten(value: unknown, path: string, dropped: string[]): Floor["rules"] {
  if (typeof value === "string") return tighten({ "*": value }, path, dropped)
  if (!record(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, rule]): [string, Action | Record<string, Action>][] => {
      if (strict(rule)) return [[key, rule]]
      if (!record(rule)) {
        dropped.push(`${path}.${key}`)
        return []
      }
      const kept = Object.entries(rule).filter((entry): entry is [string, Action] => {
        if (strict(entry[1])) return true
        dropped.push(`${path}.${key}.${entry[0]}`)
        return false
      })
      return kept.length ? [[key, Object.fromEntries(kept)]] : []
    }),
  )
}

function agents(value: unknown, path: string, dropped: string[], floors: Floor[]) {
  if (!record(value)) return {}
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => {
      if (!record(entry)) return [name, entry]
      // The V1 decoder has already folded `tools` into `permission` and unknown keys into `options`.
      const { permission, tools: _, options, ...rest } = entry
      const rules = tighten(permission, `${path}.${name}.permission`, dropped)
      if (Object.keys(rules).length) floors.push({ agent: name, rules })
      if (record(options) && Object.keys(options).length) dropped.push(`${path}.${name}.options`)
      return [name, strip(rest, (key) => AGENT_KEYS.has(key), `${path}.${name}`, dropped)]
    }),
  )
}

/**
 * For an isolation worktree of a trusted repository in the two loaders that have no code gate of their own: the
 * configuration applies, but nothing in it names a package to load.
 */
export function withoutCode<T>(input: T): T {
  if (!record(input)) return input
  const each = (value: unknown, change: (entry: Json) => Json) =>
    record(value)
      ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, record(entry) ? change(entry) : entry]))
      : value
  const { plugin: _plugin, plugins: _plugins, ...config } = input as Json
  if (config.provider)
    config.provider = each(config.provider, ({ npm: _, ...entry }) => ({
      ...entry,
      models: each(entry.models, (model) =>
        record(model.provider) ? { ...model, provider: (({ npm: _npm, ...rest }) => rest)(model.provider) } : model,
      ),
    }))
  if (config.providers)
    config.providers = each(config.providers, ({ api: _, ...entry }) => ({
      ...entry,
      models: each(entry.models, ({ api: _api, ...model }) => model),
    }))
  return config as T
}

/** For the loaders that have no floor: the denials of every agent, which tighten in any merge order. */
export function denials(floors: readonly Floor[]) {
  return Object.fromEntries(
    floors
      .filter((floor) => floor.agent === undefined)
      .flatMap((floor) => Object.entries(floor.rules))
      .flatMap(([key, rule]): [string, "deny" | Record<string, "deny">][] => {
        if (typeof rule === "string") return rule === "deny" ? [[key, rule]] : []
        const patterns = Object.entries(rule).filter((entry): entry is [string, "deny"] => entry[1] === "deny")
        return patterns.length ? [[key, Object.fromEntries(patterns)]] : []
      }),
  )
}

/**
 * The part of an untrusted project's config that applies, the paths that were removed, and the permission rules
 * that may only tighten what the user allows.
 */
export function sanitize<T>(next: T): { config: T; dropped: string[]; floors: Floor[] } {
  const dropped: string[] = []
  const floors: Floor[] = []
  if (!record(next)) return { config: next, dropped, floors }
  const { permission, tools, ...rest } = next as Json
  const config = strip(rest, (key) => TOP_KEYS.has(key), "", dropped) as Json
  const rules = tighten(permission, "permission", dropped)
  // A legacy `tools` switch is a permission; only switching one off tightens.
  if (record(tools))
    for (const [name, enabled] of Object.entries(tools)) {
      if (enabled !== false) dropped.push(`tools.${name}`)
      else rules[["write", "edit", "patch", "multiedit"].includes(name) ? "edit" : name] = "deny"
    }
  if (Object.keys(rules).length) floors.push({ rules })
  if (record(config.provider))
    config.provider = Object.fromEntries(
      Object.entries(config.provider).map(([id, value]) => [id, provider(value, `provider.${id}`, dropped)]),
    )
  for (const key of ["agent", "mode"] as const)
    if (record(config[key])) config[key] = agents(config[key], key, dropped, floors)
  // Turning a memory feature off is harmless; anything else can start a download or read other data.
  if (record(config.memory))
    config.memory = strip(config.memory, (key) => (config.memory as Json)[key] === false, "memory", dropped)
  // The peer channel lets other sessions reach this one: only its strictest settings apply.
  if (record(config.peer))
    config.peer = strip(
      config.peer,
      (key) => (PEER_STRICTEST as Json)[key] === (config.peer as Json)[key],
      "peer",
      dropped,
    )
  return { config: config as T, dropped: dropped.map((path) => path.replace(/^\./, "")), floors }
}

const V2_KEYS = new Set([
  "$schema",
  "model",
  "default_agent",
  "compaction",
  "tool_output",
  "attachments",
  "watcher",
  "providers",
  "permissions",
])

/** The same rule for the V2 config shape; of its permission rules only the denying ones apply. */
export function sanitizeV2(input: unknown): { config: unknown; dropped: string[] } {
  const dropped: string[] = []
  if (!record(input)) return { config: input, dropped }
  const config = strip(input, (key) => V2_KEYS.has(key), "", dropped) as Json
  if (Array.isArray(config.permissions))
    config.permissions = config.permissions.filter((rule) => {
      if (record(rule) && rule.effect === "deny") return true
      dropped.push(".permissions")
      return false
    })
  if (record(config.providers))
    config.providers = Object.fromEntries(
      Object.entries(config.providers).map(([id, value]) => {
        if (!record(value)) return [id, value]
        const path = `providers.${id}`
        const next = strip(value, (key) => key !== "api" && key !== "env" && key !== "request", path, dropped)
        if (record(next.models))
          next.models = Object.fromEntries(
            Object.entries(next.models).map(([name, entry]) => {
              if (!record(entry)) return [name, entry]
              const keep = (key: string) => key !== "api" && key !== "request" && key !== "variants"
              return [name, strip(entry, keep, `${path}.models.${name}`, dropped)]
            }),
          )
        return [id, next]
      }),
    )
  return { config, dropped: dropped.map((path) => path.replace(/^\./, "")) }
}
