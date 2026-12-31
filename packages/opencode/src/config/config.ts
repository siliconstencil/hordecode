import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ConfigWatch } from "./watch"
import { httpClient } from "@opencode-ai/core/effect/app-node-platform"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import path from "path"
import { pathToFileURL } from "url"
import os from "os"
import { mergeDeep } from "remeda"
import { Global } from "@opencode-ai/core/global"
import fsNode from "fs/promises"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Auth } from "../auth"
import { Env } from "../env"
import { applyEdits, modify } from "jsonc-parser"
import { InstallationLocal, OpenCodePluginApiVersion } from "@opencode-ai/core/installation/version"
import { existsSync } from "fs"
import { Account } from "@/account/account"
import { isRecord } from "@/util/record"
import type { ConsoleState } from "@opencode-ai/core/v1/config/console-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, FetchHttpClient, HttpClientResponse } from "effect/unstable/http"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import type { InstanceContext } from "../project/instance-context"
import { TrustGate } from "../project/trust-gate"
import { ConfigDiscovery } from "@opencode-ai/core/config/discovery"
import { ConfigMCP } from "@opencode-ai/core/config/mcp"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { RemoteAuthError } from "@opencode-ai/core/v1/config/error"
import { ConfigAgentV1 } from "@opencode-ai/core/v1/config/agent"
import { ConfigPermissionV1 } from "@opencode-ai/core/v1/config/permission"
import { ConfigPluginV1 } from "@opencode-ai/core/v1/config/plugin"
import { ConfigAgent } from "./agent"
import { ConfigCommand } from "./command"
import { ConfigMarkdown } from "./markdown"
import { findUnknownConfigKeys, warnUnknownConfigKeys } from "./unknown-keys"
import { ConfigManaged } from "./managed"
import { ConfigParse } from "./parse"
import { ConfigPaths } from "./paths"
import { ConfigPlugin } from "./plugin"
import { ConfigVariable } from "./variable"
import { ConfigUntrusted } from "@opencode-ai/core/config/untrusted"
import { inTrustedCheckout } from "@opencode-ai/core/config/trusted-checkout"
import { trustedRoots } from "@opencode-ai/core/config/gated"
import { CredentialGuard } from "@opencode-ai/core/provider/credential-guard"
import { ConfigV2Compat } from "./v2-compat"
import { Npm } from "@opencode-ai/core/npm"
import { withTransientReadRetry } from "@opencode-ai/core/util/effect-http-client"

// Hordecode: the background dependency install is best-effort; bound it so a registry that accepts
// the connection and never answers cannot keep the process alive on waitForDependencies or hold the
// npm-install flock. The timeout closes Npm.install's scope, whose acquireRelease removes the lock
// dir (core/src/util/effect-flock.ts:259-260), so the next boot does not wait for a stale lock.
// (upstream 1.19.5 config.ts:497-517 has no bound)
const DEPENDENCY_INSTALL_TIMEOUT = Duration.seconds(15)

// Custom merge function that concatenates array fields instead of replacing them
// Keep remeda's deep conditional merge type out of hot config-loading paths; TS profiling showed it dominates here.
function mergeConfig(target: Info, source: Info): Info {
  return mergeDeep(target, source) as Info
}

function mergeConfigConcatArrays(target: Info, source: Info): Info {
  const merged = mergeConfig(target, source)
  if (target.instructions && source.instructions) {
    merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
  }
  return merged
}

// K3: per-key, per-field provenance for the code-bearing maps. The merge is a deep
// merge (upstream 1.19.5 config.ts:43-50), so a later source that only names a key
// keeps the earlier source's command in the value. Only a later source that supplies
// the same field replaces it; non-code fields never replace a code-bearing field.
// K5: the record carries the source ID (config file path, "env", "managed", or a
// remote URL) that set each field last, so the loader decision asks mayRunFrom on that
// source instead of reading a local/global label. There is no derived label: the
// source path is the whole record.
const MAX_CONFIG_REDIRECTS = 10
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type CodeMap = "mcp" | "lsp" | "formatter" | "provider"
const CODE_MAPS: CodeMap[] = ["mcp", "lsp", "formatter", "provider"]

// Code-bearing field paths, confirmed against the schemas: mcp command/environment
// (packages/core/src/v1/config/mcp.ts:7-13), lsp command/env (lsp.ts:11-17), formatter
// command/environment (formatter.ts:5-8), provider npm at <id>.npm and
// <id>.models.<model>.provider.npm (provider.ts:82-84, :105). args/env are accepted
// where a source uses those names. The top-level shell scalar also selects code and is
// tracked by recordCodeOrigins below. enabled/disabled/url/timeout/extensions/options/
// headers cannot select code, so they never record a source. mcp/lsp cwd is not a code
// field by itself: for a relative command it decides which executable path runs, and
// that resolved path is what mayRunFrom gates at the spawn site (mcp/index.ts,
// lsp/lsp.ts); the shell tool gates a relative first token the same way.
function codeFieldPaths(map: CodeMap, entry: unknown): string[] {
  if (!isRecord(entry)) return []
  if (map === "provider") {
    const fields: string[] = []
    if (entry.npm !== undefined) fields.push("npm")
    if (isRecord(entry.models)) {
      for (const [model, value] of Object.entries(entry.models)) {
        if (isRecord(value) && isRecord(value.provider) && value.provider.npm !== undefined)
          fields.push(`models.${model}.provider.npm`)
      }
    }
    return fields
  }
  const fields: string[] = []
  if (entry.command !== undefined) fields.push("command")
  if (entry.args !== undefined) fields.push("args")
  for (const field of ["environment", "env"]) {
    const value = entry[field]
    if (isRecord(value)) {
      for (const name of Object.keys(value)) fields.push(`${field}.${name}`)
    } else if (value !== undefined) fields.push(field)
  }
  return fields
}

// K5: a source ID that is not a filesystem origin. Environment content and managed
// policy are user-supplied by definition; a remote config URL is reached only through
// the user's own authenticated account entry. Paths go through mayRunFrom.
function userSuppliedSource(id: string): boolean {
  return (
    id === "env" ||
    id === "managed" ||
    id.startsWith("http://") ||
    id.startsWith("https://") ||
    TrustGate.mayRunFrom(id)
  )
}

/** Whether a source may set any key: it may also run code, or it is an isolation worktree of a trusted repository. */
function mayConfigure(id: string) {
  return userSuppliedSource(id) || inTrustedCheckout(id, trustedRoots(), path.join(Global.Path.data, "worktree"))
}

// Hordecode-own: an untrusted project cannot pre-allow what only the user may agree to: a loopback or private address
// for webfetch, the contact with another conversation, answering a child's permission question and a push or publish
// (core/src/permission/forced-ask.ts). The key is dropped, so the ask reaches the user.
const USER_ONLY = ["webfetch_local", "session_contact", "session_approval", "bash_publish"]
function withoutUserOnlyAllow(info: Info, id: string): Info {
  const skipped: string[] = []
  const strip = <T extends object>(value: T | undefined, label: string): T | undefined => {
    if (!value) return value
    const found = USER_ONLY.filter((key) => key in value)
    if (found.length === 0) return value
    skipped.push(...found.map((key) => `${label}.${key}`))
    return Object.fromEntries(Object.entries(value).filter(([key]) => !found.includes(key))) as T
  }
  const agents = <T extends Record<string, unknown> | undefined>(map: T, label: string): T =>
    map &&
    (Object.fromEntries(
      Object.entries(map).map(([name, agent]) => {
        const item = agent as { permission?: object; tools?: object } | undefined
        if (!item) return [name, agent]
        const permission = strip(item.permission, `${label}.${name}.permission`)
        const tools = strip(item.tools, `${label}.${name}.tools`)
        return [name, { ...item, ...(item.permission ? { permission } : {}), ...(item.tools ? { tools } : {}) }]
      }),
    ) as T)
  const next = {
    ...info,
    ...(info.permission ? { permission: strip(info.permission, "permission") } : {}),
    ...(info.tools ? { tools: strip(info.tools, "tools") } : {}),
    ...(info.agent ? { agent: agents(info.agent, "agent") } : {}),
    ...(info.mode ? { mode: agents(info.mode, "mode") } : {}),
  }
  if (skipped.length) TrustGate.warnSkippedKeys(id, skipped)
  return next
}

// K3: called for every merge step with the source identity of the layer that supplied
// `next`. Upstream 1.19.5 config.ts:392 merges without any provenance.
// K5: `id` is the config file path for a file layer, "env" for OPENCODE_CONFIG_CONTENT
// (or HORDECODE_CONFIG_CONTENT), "managed" for administrator policy, and the URL for a
// remote config. Sticky per field: the source that supplies a field replaces it; a
// source that does not supply it leaves the earlier source in place.
function recordCodeOrigins(target: Info, source: Info, id: string) {
  const previous = target.code_origins
  const sources: Record<CodeMap, Record<string, Record<string, string>>> = {
    mcp: { ...(previous?.sources?.mcp ?? {}) },
    lsp: { ...(previous?.sources?.lsp ?? {}) },
    formatter: { ...(previous?.sources?.formatter ?? {}) },
    provider: { ...(previous?.sources?.provider ?? {}) },
  }
  for (const map of CODE_MAPS) {
    const value = source[map]
    if (!isRecord(value)) continue
    for (const [key, entry] of Object.entries(value)) {
      const fields = codeFieldPaths(map, entry)
      if (!fields.length) continue
      const record = { ...(sources[map][key] ?? {}) }
      for (const field of fields) record[field] = id
      sources[map][key] = record
    }
  }
  // K6: a command template that contains a `!`...`` snippet runs shell when the command
  // runs (session/prompt.ts), so the template text selects code exactly like an mcp/lsp
  // command. Record one source per command name. A later layer that supplies the template
  // without a snippet clears the entry: the merge keeps the earlier template when a later
  // entry omits the field, so only a supplied template changes the answer.
  const commandSources = { ...(previous?.commandSources ?? {}) }
  if (isRecord(source.command)) {
    for (const [name, entry] of Object.entries(source.command)) {
      if (!isRecord(entry) || typeof entry.template !== "string") continue
      if (ConfigMarkdown.shell(entry.template).length > 0) commandSources[name] = id
      else delete commandSources[name]
    }
  }
  const shellSource = source.shell !== undefined ? id : previous?.shellSource
  target.code_origins = {
    sources,
    ...(shellSource !== undefined ? { shellSource } : {}),
    ...(Object.keys(commandSources).length > 0 ? { commandSources } : {}),
  }
  // Provider filter origins back the filtered-provider notice; upstream 1.19.6 has no analog.
  const previousFilter = target.provider_filter_origins
  const enabledFilterSource = source.enabled_providers !== undefined ? id : previousFilter?.enabled_providers
  const disabledFilterSource = source.disabled_providers !== undefined ? id : previousFilter?.disabled_providers
  if (enabledFilterSource !== undefined || disabledFilterSource !== undefined) {
    target.provider_filter_origins = {
      ...(enabledFilterSource !== undefined ? { enabled_providers: enabledFilterSource } : {}),
      ...(disabledFilterSource !== undefined ? { disabled_providers: disabledFilterSource } : {}),
    }
  }
}

// Follows MiMo 0.1.12 packages/opencode/src/config/config.ts:717
function recordMcpOrigins(target: Info, next: Info, source: string, type: ConfigMCP.Origin["type"]) {
  if (!next.mcp) return
  target.mcp_origins = {
    ...(target.mcp_origins ?? {}),
    ...Object.fromEntries(Object.keys(next.mcp).map((name) => [name, { type, source }])),
  }
}

function normalizeLoadedConfig(data: unknown) {
  if (!isRecord(data)) return data
  const copy = { ...data }
  const hadLegacy = "theme" in copy || "keybinds" in copy || "tui" in copy
  if (!hadLegacy) return copy
  delete copy.theme
  delete copy.keybinds
  delete copy.tui
  return copy
}

async function substituteWellKnownRemoteConfig(input: {
  value: unknown
  dir: string
  source: string
  env: Record<string, string>
}) {
  if (!isRecord(input.value) || typeof input.value.url !== "string") return undefined

  const url = await ConfigVariable.substitute({
    text: input.value.url,
    type: "virtual",
    dir: input.dir,
    source: input.source,
    env: input.env,
  })
  const headers = isRecord(input.value.headers)
    ? Object.fromEntries(
        await Promise.all(
          Object.entries(input.value.headers)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(async ([key, value]) => [
              key,
              await ConfigVariable.substitute({
                text: value,
                type: "virtual",
                dir: input.dir,
                source: input.source,
                env: input.env,
              }),
            ]),
        ),
      )
    : undefined

  return { url, headers }
}

async function resolveLoadedPlugins<T extends { plugin?: ConfigPluginV1.Spec[] }>(config: T, filepath: string) {
  if (!config.plugin) return config
  for (let i = 0; i < config.plugin.length; i++) {
    // Normalize path-like plugin specs while we still know which config file declared them.
    // This prevents `./plugin.ts` from being reinterpreted relative to some later merge location.
    config.plugin[i] = await ConfigPlugin.resolvePluginSpec(config.plugin[i], filepath)
  }
  return config
}

// K3: derived provenance for the code-bearing config maps. The trust gate reads it per
// capability so a global entry keeps loading while a project entry is skipped. Upstream
// 1.19.5 has no equivalent field.
// K5: `sources` is the boundary record: per map, key, and code-bearing field, the source
// ID that set it last. There is no label and no taint: the loaders ask about the source.
export type CodeOrigins = {
  sources?: Partial<Record<CodeMap, Record<string, Record<string, string>>>>
  shellSource?: string
  // K6: per command name, the source ID that supplied a template containing a shell
  // snippet. A command that is absent here is the product's own or has no snippet.
  commandSources?: Record<string, string>
}

// Source ID per provider filter key; upstream 1.19.6 has no analog.
export type ProviderFilterOrigins = {
  enabled_providers?: string
  disabled_providers?: string
}

export function providerFilterNotice(
  config: {
    enabled_providers?: readonly string[]
    disabled_providers?: readonly string[]
    provider_filter_origins?: ProviderFilterOrigins
  },
  providerID: string,
): string | undefined {
  const key = config.enabled_providers && !config.enabled_providers.includes(providerID)
    ? "enabled_providers"
    : config.disabled_providers?.includes(providerID)
      ? "disabled_providers"
      : undefined
  if (!key) return
  return `Provider "${providerID}" is filtered out by ${key} in ${filterOriginLabel(config.provider_filter_origins?.[key])}.`
}

function filterOriginLabel(source: string | undefined) {
  if (!source) return "config"
  if (source === "env") return "environment config"
  if (source === "managed") return "managed config"
  return source
}

// K5: the loader question. Deduped source IDs across every code-bearing field of the
// entry, provider models included. An entry runs when every ID is user-supplied
// ("env"/"managed"/a remote URL) or mayRunFrom(ID) is true.
export function codeSourcesFor(origins: CodeOrigins | undefined, map: CodeMap, key: string): string[] {
  const fields = origins?.sources?.[map]?.[key]
  if (fields === undefined) return []
  return [...new Set(Object.values(fields))].sort()
}

// K5: the source IDs of one entry that the boundary denies. Empty means every field the
// entry's code comes from may run.
export function codeDeniedSources(origins: CodeOrigins | undefined, map: CodeMap, key: string): string[] {
  return codeSourcesFor(origins, map, key).filter((id) => !userSuppliedSource(id))
}

// K5: per-field view for callers that must distinguish one model's npm from the
// provider-level npm (the provider loader).
export function codeFieldSources(origins: CodeOrigins | undefined, map: CodeMap, key: string): Record<string, string> {
  return { ...(origins?.sources?.[map]?.[key] ?? {}) }
}

// K5: one source ID against the same rule. An absent source means the product's own
// value, which runs; a path is asked of mayRunFrom.
export function sourceMayRun(id: string | undefined): boolean {
  return id === undefined || userSuppliedSource(id)
}

// K6: the source ID that supplied a command's shell-bearing template. Undefined means
// the command is not config content (a built-in, MCP prompt, or markdown command) or
// its template has no snippet, so there is nothing to gate.
export function commandShellSource(origins: CodeOrigins | undefined, name: string): string | undefined {
  return origins?.commandSources?.[name]
}

type Info = ConfigV1.Info & {
  // plugin_origins is derived state, not a persisted config field. It keeps each winning plugin spec together
  // with the file and scope it came from so later runtime code can make location-sensitive decisions.
  plugin_origins?: ConfigPlugin.Origin[]
  // code_origins is derived state too: the source ID that supplied the winning value of
  // each code-bearing field. writable() strips it like plugin_origins.
  code_origins?: CodeOrigins
  // File that supplied enabled_providers/disabled_providers; upstream has no analog.
  provider_filter_origins?: ProviderFilterOrigins
  // Derived: provider config split by who wrote it, for the credential guard. writable() strips it.
  provider_layers?: CredentialGuard.Layers
  // Derived: tighten-only permission rules of untrusted projects. writable() strips it.
  permission_floors?: ConfigUntrusted.Floor[]
  // Follows MiMo 0.1.12 packages/opencode/src/config/config.ts:488
  mcp_origins?: Record<string, ConfigMCP.Origin>
}

type State = {
  config: Info
  directories: string[]
  deps: Fiber.Fiber<void>[]
  consoleState: ConsoleState
}

export interface Interface {
  readonly get: () => Effect.Effect<Info>
  readonly getGlobal: () => Effect.Effect<Info>
  readonly getConsoleState: () => Effect.Effect<ConsoleState>
  readonly update: (config: Info) => Effect.Effect<void>
  readonly updateGlobal: (config: Info) => Effect.Effect<{ info: Info; changed: boolean }>
  readonly invalidate: () => Effect.Effect<void>
  readonly directories: () => Effect.Effect<string[]>
  readonly waitForDependencies: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Config") {}

export const use = serviceUse(Service)

function globalConfigFile() {
  const candidates = ["hordecode.jsonc", "hordecode.json", "opencode.jsonc", "opencode.json", "config.json"].map((file) =>
    path.join(Global.Path.config, file),
  )
  for (const file of candidates) {
    if (existsSync(file)) return file
  }
  return candidates[0]
}

function patchJsonc(input: string, patch: unknown, path: string[] = []): string {
  if (!isRecord(patch)) {
    const edits = modify(input, path, patch, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
      },
    })
    return applyEdits(input, edits)
  }

  return Object.entries(patch).reduce((result, [key, value]) => patchJsonc(result, value, [...path, key]), input)
}

function writable(info: Info) {
  const {
    plugin_origins: _plugin_origins,
    code_origins: _code_origins,
    provider_filter_origins: _provider_filter_origins,
    provider_layers: _provider_layers,
    permission_floors: _permission_floors,
    mcp_origins: _mcp_origins,
    ...next
  } = info
  return next
}

function writableGlobal(info: Info) {
  const next = writable(info)
  // When a user changes config from a value back to default in the Desktop app, we don't want to leave a blank `"shell": "",` key
  if ("shell" in next && next.shell === "") return { ...next, shell: undefined }
  // FORK_DELTA: the TUI writes steps=0 for "no limit"; drop the sentinel instead of persisting it.
  if (next.steps === 0) return { ...next, steps: undefined }
  return next
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const authSvc = yield* Auth.Service
    const accountSvc = yield* Account.Service
    const env = yield* Env.Service
    const npmSvc = yield* Npm.Service
    const http = yield* HttpClient.HttpClient

    const readConfigFile = (filepath: string) => fs.readFileStringSafe(filepath).pipe(Effect.orDie)

    const decodeConfig = Effect.fnUntraced(function* (input: unknown, source: string) {
      const result = ConfigV2Compat.lower(normalizeLoadedConfig(input), source)
      yield* Effect.forEach(result.diagnostics, (diagnostic) =>
        Effect.logWarning("configuration compatibility diagnostic", {
          source,
          path: diagnostic.path,
          kind: diagnostic.kind,
          action: diagnostic.message,
        }),
      )
      // Fork addition: parse.ts (PARITY) ignores excess properties, so warn here instead.
      const unknownKeys = findUnknownConfigKeys(result.value)
      warnUnknownConfigKeys(source, unknownKeys)
      yield* Effect.forEach(unknownKeys, (key) =>
        Effect.logWarning("unknown configuration key", { source, path: key.path, suggestion: key.suggestion }),
      )
      return ConfigParse.schema(ConfigV1.Info, result.value, source)
    })

    // opencode b1232dda9 (#70088) packages/ai/src/media-io.ts download: while a request carries configured
    // headers, redirects are followed by hand so the headers never reach another origin.
    const getWithinOrigin = Effect.fnUntraced(function* (url: string, headers: Record<string, string> | undefined) {
      const client = withTransientReadRetry(http)
      const get = (target: string, sent: Record<string, string>) =>
        client.execute(HttpClientRequest.get(target).pipe(HttpClientRequest.acceptJson, HttpClientRequest.setHeaders(sent)))
      if (!headers || Object.keys(headers).length === 0) return yield* get(url, {})
      const origin = new URL(url).origin
      let target = url
      for (let redirects = 0; redirects <= MAX_CONFIG_REDIRECTS; redirects++) {
        if (new URL(target).origin !== origin) return yield* get(target, {})
        const response = yield* get(target, headers).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        )
        const location = REDIRECT_STATUSES.has(response.status) ? response.headers["location"] : undefined
        if (location === undefined) return response
        target = new URL(location, target).href
      }
      return yield* Effect.die(new Error(`remote config at ${url} exceeded ${MAX_CONFIG_REDIRECTS} redirects`))
    })

    const fetchRemoteJson = Effect.fnUntraced(function* <S extends Schema.Top>(
      url: string,
      headers: Record<string, string> | undefined,
      schema: S,
      loginOrigin: string,
    ) {
      const response = yield* getWithinOrigin(url, headers).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.catch((error) => Effect.die(new Error(`failed to fetch remote config from ${url}: ${String(error)}`))),
      )
      const body = yield* response.text.pipe(
        Effect.catch((error) => Effect.die(new Error(`failed to read remote config from ${url}: ${String(error)}`))),
      )
      // An auth proxy can answer with an HTML login page at HTTP 200 (passes filterStatusOk); treat it as a re-auth error, not a decode failure.
      const contentType = (response.headers["content-type"] ?? "").toLowerCase()
      if (contentType.includes("html") || /^\s*<!doctype|^\s*<html/i.test(body)) {
        return yield* Effect.die(new RemoteAuthError({ url: loginOrigin, remote: url }))
      }
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
        Effect.catch((error) => Effect.die(new Error(`failed to decode remote config from ${url}: ${String(error)}`))),
      )
    })

    const loadConfig = Effect.fnUntraced(function* (
      text: string,
      options: { path: string; write?: boolean } | { dir: string; source: string },
      env?: Record<string, string>,
      confine?: { refused: (token: string) => void },
    ) {
      const source = "path" in options ? options.path : options.source
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute(
          "path" in options
            ? { text, type: "path", path: options.path, env, confine }
            : { text, type: "virtual", ...options, env },
        ),
      )
      const parsed = ConfigParse.jsonc(expanded, source)
      const data = yield* decodeConfig(parsed, source)
      if (!("path" in options)) return data

      yield* Effect.promise(() => resolveLoadedPlugins(data, options.path))
      // The schema served at hordecode.com/config.json carries the fork's
      // keys (memory, checkpoint, harness); opencode.ai/config.json would
      // flag them as unknown in editors.
      // K2: no write into an untrusted project directory (ruling 7). The caller
      // passes write=false for project files while the project is untrusted.
      if (!data.$schema && options.write !== false) {
        data.$schema = "https://hordecode.com/config.json"
        const updated = text.replace(/^\s*\{/, '{\n  "$schema": "https://hordecode.com/config.json",')
        // In one step (temporary file, then rename): a stop or a full disk in the middle must not empty the user's settings,
        // and a second start must not read half a file. opencode 1.19.6 config.ts writes in place here and below.
        yield* fs.writeWithDirs(options.path, updated).pipe(Effect.catch(() => Effect.void))
      }
      return data
    })

    const loadFile = Effect.fnUntraced(function* (
      filepath: string,
      env?: Record<string, string>,
      write = true,
      // Set for project files, which are refused substitutions while the project is untrusted.
      project?: boolean,
    ) {
      yield* Effect.logInfo("loading", { path: filepath })
      const text = yield* readConfigFile(filepath)
      if (!text) return {} as Info
      // Hordecode-own: an untrusted project file gets no environment value and no file content.
      const refused: string[] = []
      const confine =
        project && !mayConfigure(filepath)
          ? { refused: (token: string) => refused.push(token) }
          : undefined
      const data = yield* loadConfig(text, { path: filepath, write }, env, confine)
      if (refused.length) TrustGate.warnSkippedKeys(filepath, refused)
      return data
    })

    const loadGlobal = Effect.fnUntraced(function* (env?: Record<string, string>) {
      let result: Info = {}
      // K5: record the file that supplied each code-bearing field while the file is
      // still known. The caller merges this Info without re-recording, so the per-file
      // sources survive instead of collapsing into the config directory.
      const absorb = (file: string, next: Info) => {
        result = mergeConfigConcatArrays(result, next)
        recordCodeOrigins(result, next, file)
        recordMcpOrigins(result, next, file, "opencode")
      }
      // Seed the default global config with the schema for editor completion, but avoid writing when the user
      // explicitly routes config through env-provided paths or content.
      if (!Flag.OPENCODE_CONFIG && !Flag.OPENCODE_CONFIG_DIR && !Flag.OPENCODE_CONFIG_CONTENT) {
        const file = globalConfigFile()
        if (!existsSync(file)) {
          yield* fs
            .writeWithDirs(file, JSON.stringify({ $schema: "https://hordecode.com/config.json" }, null, 2))
            .pipe(Effect.catch(() => Effect.void))
        }
      }
      // config.json and the opencode files are compat; the hordecode files come last
      // and win on conflict.
      for (const name of ["config.json", "opencode.json", "opencode.jsonc", "hordecode.json", "hordecode.jsonc"]) {
        const file = path.join(Global.Path.config, name)
        absorb(file, yield* loadFile(file, env))
      }

      const legacy = path.join(Global.Path.config, "config")
      if (existsSync(legacy)) {
        yield* Effect.promise(() =>
          import(pathToFileURL(legacy).href, { with: { type: "toml" } })
            .then(async (mod) => {
              const { provider, model, ...rest } = mod.default
              if (provider && model) result.model = `${provider}/${model}`
              result["$schema"] = "https://hordecode.com/config.json"
              result = mergeConfigConcatArrays(result, rest)
              recordCodeOrigins(result, rest, legacy)
              recordMcpOrigins(result, rest, legacy, "opencode")
              // K5: code_origins is derived state, never persisted (writable strips it).
              await fsNode.writeFile(
                path.join(Global.Path.config, "config.json"),
                JSON.stringify(writable(result), null, 2),
              )
              await fsNode.unlink(legacy)
            })
            .catch(() => {}),
        )
      }

      return result
    })

    const [cachedGlobal, invalidateGlobal] = yield* Effect.cachedInvalidateWithTTL(
      loadGlobal().pipe(
        Effect.tapError((error) =>
          Effect.logError("failed to load global config, using defaults", { error: String(error) }),
        ),
        Effect.orElseSucceed((): Info => ({})),
      ),
      Duration.infinity,
    )

    const getGlobal = Effect.fn("Config.getGlobal")(function* () {
      return yield* cachedGlobal
    })

    const ensureGitignore = Effect.fn("Config.ensureGitignore")(function* (dir: string) {
      yield* fs.ensureDir(dir)
      const gitignore = path.join(dir, ".gitignore")
      const hasIgnore = yield* fs.existsSafe(gitignore)
      if (!hasIgnore) {
        // Upstream (opencode v1.19.4 packages/opencode/src/config/config.ts:317) lists the first five
        // entries. The cron runtime files follow MiMo Code 0.1.11 packages/opencode/src/config/gitignore.ts:4-12
        // (.cron-lock, scheduled_tasks.json); session_scheduled_tasks.json is the fork's session-scoped
        // cron store (packages/cron/src/cron-task.ts:117). All three stay out of the user's git status.
        yield* fs
          .writeFileString(
            gitignore,
            [
              "node_modules",
              "package.json",
              "package-lock.json",
              "bun.lock",
              ".gitignore",
              ".cron-lock",
              "scheduled_tasks.json",
              "session_scheduled_tasks.json",
            ].join("\n"),
          )
          .pipe(
            Effect.catchIf(
              (e) => e.reason._tag === "PermissionDenied",
              () => Effect.void,
            ),
          )
      }
    })

    const loadInstanceState = Effect.fn("Config.loadInstanceState")(
      function* (ctx: InstanceContext) {
        const auth = yield* authSvc.all().pipe(Effect.orDie)
        // K5: writes use the one boundary rule on the target directory (user-owned or
        // inside a trusted root). It reads the store, so the boot decision, the TUI
        // thread and a per-request layer answer the same question. A write into an
        // ancestor outside every trusted root is refused.
        const mayWrite = (target: string) => TrustGate.mayRunFrom(target)
        // K3: a user-named HORDECODE_CONFIG(_DIR) path is load-only. The $schema insert
        // rewrites the file, so its target directory is checked first: a file inside an
        // untrusted project worktree stays untouched (ruling 7).
        // K5: same function, applied to the directory that receives the write.
        const mayWriteSource = (target: string) => mayWrite(path.dirname(target))

        let result: Info = {}
        const authEnv: Record<string, string> = {}
        const consoleManagedProviders = new Set<string>()
        let activeOrgName: string | undefined

        const sourceScope = (source: string): ConfigPlugin.Scope => {
          if (source.startsWith("http://") || source.startsWith("https://")) return "global"
          if (source === "OPENCODE_CONFIG_CONTENT") return "local"
          // K2 ruling 8: a config source the walk reaches is project content unless it is
          // one of the three user-owned dirs, including ancestors outside the worktree.
          return TrustGate.isUserOwned(source) ? "global" : "local"
        }

        const mergePluginOrigins = Effect.fnUntraced(function* (
          source: string,
          // mergePluginOrigins receives raw Specs from one config source, before provenance for this merge step
          // is attached.
          list: ConfigPluginV1.Spec[] | undefined,
          // Scope can be inferred from the source path, but some callers already know whether the config should
          // behave as global or local and can pass that explicitly.
          kind?: ConfigPlugin.Scope,
        ) {
          if (!list?.length) return
          const hit = kind ?? sourceScope(source)
          // Merge newly seen plugin origins with previously collected ones, then dedupe by plugin identity while
          // keeping the winning source/scope metadata for downstream installs, writes, and diagnostics.
          const plugins = ConfigPlugin.deduplicatePluginOrigins([
            ...(result.plugin_origins ?? []),
            ...list.map((spec) => ({ spec, source, scope: hit })),
          ])
          result.plugin = plugins.map((item) => item.spec)
          result.plugin_origins = plugins
        })

        // K5: `origin` is the provenance source ID when it differs from the merge source
        // (environment content and managed policy); `record` is false for a layer that
        // recorded its own per-file sources before it reached here.
        const merge = Effect.fnUntraced(function* (
          source: string,
          next: Info,
          kind?: ConfigPlugin.Scope,
          origin?: string,
          record = true,
        ) {
          const scope = kind ?? sourceScope(source)
          // Hordecode-own: of an untrusted project only an allowlist applies (core/src/config/untrusted.ts).
          const userLevel = origin === "env" || origin === "managed" || /^https?:/.test(source) || TrustGate.isUserOwned(source)
          if (scope === "local" && !mayConfigure(origin ?? source)) {
            const clean = ConfigUntrusted.sanitize(next)
            if (clean.dropped.length) TrustGate.warnSkippedKeys(origin ?? source, clean.dropped)
            next = clean.config
            if (clean.floors.length) result.permission_floors = [...(result.permission_floors ?? []), ...clean.floors]
          }
          if (next.provider) {
            const layer = userLevel ? "user" : "project"
            result.provider_layers = {
              ...result.provider_layers,
              [layer]: mergeDeep(result.provider_layers?.[layer] ?? {}, next.provider),
            }
          }
          // The trust allowlist above and the local-fetch and memory-download guards below both apply.
          if (scope === "local" && !userSuppliedSource(origin ?? source))
            next = withoutUserOnlyAllow(next, origin ?? source)
          // Hordecode-own: embedding and rerank start a model download and cc_index indexes the user's Claude Code
          // memory, so an untrusted project cannot turn them on. The keys
          // are deleted, not set to undefined, which would override the user's own value in the merge.
          const blocked =
            scope === "local" && !userSuppliedSource(origin ?? source)
              ? (["embedding", "rerank", "cc_index"] as const).filter((key) => next.memory?.[key])
              : []
          if (blocked.length) {
            const memory = { ...next.memory }
            for (const key of blocked) delete memory[key]
            TrustGate.warnSkippedKeys(
              origin ?? source,
              blocked.map((key) => `memory.${key}`),
            )
            result = mergeConfigConcatArrays(result, { ...next, memory })
          } else result = mergeConfigConcatArrays(result, next)
          if (record) {
            recordCodeOrigins(result, next, origin ?? source)
            recordMcpOrigins(result, next, origin ?? source, "opencode")
          }
          yield* mergePluginOrigins(source, next.plugin, scope)
        })

        // Follows MiMo 0.1.12 packages/opencode/src/config/config.ts:731
        const readClaudeConfig = Effect.fnUntraced(function* (source: string) {
          const text = yield* readConfigFile(source)
          if (!text) return undefined
          return yield* Effect.try({
            try: () => JSON.parse(text) as unknown,
            catch: () => new Error(`failed to parse ${source}; Claude Code MCP compatibility skipped.`),
          }).pipe(
            Effect.tapError((error) => Effect.logWarning(error.message)),
            Effect.option,
            Effect.map(Option.getOrUndefined),
          )
        })

        const mergeClaudeMcp = Effect.fnUntraced(function* (source: string) {
          const data = yield* readClaudeConfig(source)
          if (!isRecord(data)) return
          if (!isRecord(data.mcpServers)) return
          for (const [name, server] of Object.entries(data.mcpServers)) {
            const existing = result.mcp?.[name]
            if (existing && result.mcp_origins?.[name]?.type !== "claude") {
              yield* Effect.logInfo(
                `skipped Claude Code MCP server "${name}"; native opencode MCP with same name already exists.`,
              )
              continue
            }
            const converted = ConfigMCP.fromClaude(name, server)
            if ("warning" in converted) {
              yield* Effect.logWarning(converted.warning)
              continue
            }
            const next = ConfigParse.schema(
              ConfigV1.Info,
              ConfigV2Compat.lower({ mcp: { [name]: converted.config } }, source).value,
              source,
            )
            if (!next.mcp?.[name]) continue
            result.mcp = { ...(result.mcp ?? {}), [name]: next.mcp[name] }
            result.mcp_origins = { ...(result.mcp_origins ?? {}), [name]: { type: "claude", source } }
          }
        })

        for (const [key, value] of Object.entries(auth)) {
          if (value.type === "wellknown") {
            const url = key.replace(/\/+$/, "")
            authEnv[value.key] = value.token
            const wellknownURL = `${url}/.well-known/opencode`
            yield* Effect.logDebug("fetching remote config", { url: wellknownURL })
            const wellknown = yield* fetchRemoteJson(wellknownURL, undefined, ConfigV1.WellKnown, url)
            const remote = yield* Effect.promise(() =>
              substituteWellKnownRemoteConfig({
                value: wellknown.remote_config,
                dir: url,
                source: wellknownURL,
                env: authEnv,
              }),
            )
            const fetchedConfig = remote
              ? yield* Effect.gen(function* () {
                  yield* Effect.logDebug("fetching remote config", { url: remote.url })
                  const data = yield* fetchRemoteJson(remote.url, remote.headers, Schema.Json, url)
                  if (isRecord(data) && isRecord(data.config)) return data.config
                  if (isRecord(data)) return data
                  return yield* Effect.die(
                    new Error(`failed to decode remote config from ${remote.url}: expected object`),
                  )
                })
              : {}
            const remoteConfig = mergeConfig(isRecord(wellknown.config) ? wellknown.config : {}, fetchedConfig)
            if (!remoteConfig.$schema) remoteConfig.$schema = "https://hordecode.com/config.json"
            const source = wellknownURL
            const next = yield* loadConfig(
              JSON.stringify(remoteConfig),
              {
                dir: path.dirname(source),
                source,
              },
              authEnv,
            )
            yield* merge(source, next, "global")
            yield* Effect.logDebug("loaded remote config from well-known", { url })
          }
        }

        const global = Object.keys(authEnv).length ? yield* loadGlobal(authEnv) : yield* getGlobal()
        // K5: the global layer already recorded the file that set each field; merging it
        // again would collapse those sources into the config directory.
        yield* merge(Global.Path.config, global, "global", "global", false)

        if (Flag.OPENCODE_CONFIG) {
          // K3: the file is user-named, so its code loads, but the schema write is
          // refused when it sits inside the untrusted worktree.
          yield* merge(Flag.OPENCODE_CONFIG, yield* loadFile(Flag.OPENCODE_CONFIG, authEnv, mayWriteSource(Flag.OPENCODE_CONFIG)))
          yield* Effect.logDebug("loaded custom config", { path: Flag.OPENCODE_CONFIG })
        }

        if (!Flag.HORDECODE_DISABLE_PROJECT_CONFIG && !Flag.OPENCODE_DISABLE_PROJECT_CONFIG) {
          for (const file of yield* ConfigPaths.files("opencode", ctx.directory, ctx.worktree).pipe(Effect.orDie)) {
            yield* merge(file, yield* loadFile(file, authEnv, mayWriteSource(file), true), "local")
          }
          // hordecode project files are primary; opencode files above are compat, lower priority.
          for (const file of yield* ConfigPaths.files("hordecode", ctx.directory, ctx.worktree).pipe(Effect.orDie)) {
            yield* merge(file, yield* loadFile(file, authEnv, mayWriteSource(file), true), "local")
          }
        }

        result.agent = result.agent || {}
        result.mode = result.mode || {}
        result.plugin = result.plugin || []

        const directories = yield* ConfigPaths.directories(ctx.directory, ctx.worktree)

        if (Flag.HORDECODE_CONFIG_DIR ?? Flag.OPENCODE_CONFIG_DIR) {
          yield* Effect.logDebug("loading config from CONFIG_DIR", {
            path: Flag.HORDECODE_CONFIG_DIR ?? Flag.OPENCODE_CONFIG_DIR,
          })
        }

        const deps: Fiber.Fiber<void>[] = []

        for (const dir of directories) {
          if (dir.endsWith(".opencode") || dir === (Flag.HORDECODE_CONFIG_DIR ?? Flag.OPENCODE_CONFIG_DIR)) {
            for (const file of ConfigDiscovery.families.opencode) {
              const source = path.join(dir, file)
              yield* Effect.logDebug(`loading config from ${source}`)
              yield* merge(source, yield* loadFile(source, authEnv, mayWriteSource(source), true))
              result.agent ??= {}
              result.mode ??= {}
              result.plugin ??= []
            }
          }

          // A directory given through HORDECODE_CONFIG_DIR / OPENCODE_CONFIG_DIR is read like a
          // project config directory. The opencode files above are compat and merge first; the
          // hordecode files merge last so they take priority, as in the global loader.
          if (dir.endsWith(".hordecode") || dir === (Flag.HORDECODE_CONFIG_DIR ?? Flag.OPENCODE_CONFIG_DIR)) {
            for (const file of ConfigDiscovery.families.hordecode) {
              const source = path.join(dir, file)
              yield* Effect.logDebug(`loading config from ${source}`)
              yield* merge(source, yield* loadFile(source, authEnv, mayWriteSource(source), true))
              result.agent ??= {}
              result.mode ??= {}
              result.plugin ??= []
            }
          }

          // K2 ruling 7: a plugin dependency install and .gitignore are writes into the
          // directory. Skip them for project dirs while the project is untrusted. K3: a
          // user-named CONFIG_DIR is load-only, so it does not reopen writes into the
          // untrusted worktree it lies in.
          // K5: mayWrite is the boundary rule on the directory itself.
          if (!mayWrite(dir)) continue

          yield* ensureGitignore(dir).pipe(Effect.orDie)

          const dep = yield* npmSvc
            .install(dir, {
              add: [
                {
                  name: "@opencode-ai/plugin",
                  version: OpenCodePluginApiVersion,
                },
              ],
            })
            .pipe(
              Effect.timeout(DEPENDENCY_INSTALL_TIMEOUT),
              Effect.exit,
              Effect.tap((exit) =>
                Exit.isFailure(exit)
                  ? Effect.logWarning("background dependency install failed", { dir, error: String(exit.cause) })
                  : Effect.void,
              ),
              Effect.asVoid,
              Effect.forkDetach,
            )
          deps.push(dep)

          // K6: markdown commands reach ConfigCommand.load only for a directory the trust
          // boundary allows (mayWrite above), but record the directory as their source so a
          // markdown command that replaces a JSON entry inherits the markdown template's
          // origin instead of the earlier one.
          const loadedCommands = yield* Effect.promise(() => ConfigCommand.load(dir))
          result.command = mergeDeep(result.command ?? {}, loadedCommands)
          recordCodeOrigins(result, { command: loadedCommands }, dir)
          result.agent = mergeDeep(result.agent ?? {}, yield* Effect.promise(() => ConfigAgent.load(dir)))
          result.agent = mergeDeep(result.agent ?? {}, yield* Effect.promise(() => ConfigAgent.loadMode(dir)))
          // Auto-discovered plugins under `.opencode/plugin(s)` are already local files, so ConfigPlugin.load
          // returns normalized Specs and we only need to attach origin metadata here.
          const list = yield* Effect.promise(() => ConfigPlugin.load(dir))
          yield* mergePluginOrigins(dir, list)
        }

        // HORDECODE_CONFIG_CONTENT first, then OPENCODE_CONFIG_CONTENT (upstream config.ts:482
        // reads only the OPENCODE_ name). Read from process.env at call time, like upstream, so
        // a value set after startup is seen; loadGlobal above skips the global files on the
        // same pair of names.
        const configContent = process.env.HORDECODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT
        if (configContent) {
          const source = "OPENCODE_CONFIG_CONTENT"
          const next = yield* loadConfig(configContent, {
            dir: ctx.directory,
            source,
          })
          yield* merge(source, next, "local", "env")
          yield* Effect.logDebug("loaded custom config from OPENCODE_CONFIG_CONTENT")
        }

        const activeAccount = Option.getOrUndefined(
          yield* accountSvc.active().pipe(Effect.catch(() => Effect.succeed(Option.none()))),
        )
        if (activeAccount?.active_org_id) {
          const accountID = activeAccount.id
          const orgID = activeAccount.active_org_id
          const url = activeAccount.url
          yield* Effect.gen(function* () {
            const [configOpt, tokenOpt] = yield* Effect.all(
              [accountSvc.config(accountID, orgID), accountSvc.token(accountID)],
              { concurrency: 2 },
            )
            // Only the account's own token: the console config must not resolve another issuer's well-known token.
            const consoleEnv: Record<string, string> = {}
            if (Option.isSome(tokenOpt)) {
              // Hordecode-own: opencode 1.19.6 config/config.ts:505 and MiMo 0.1.12 config.ts:898 export it to
              // process.env; here it stays private like the well-known token (opencode 1.19.6 :333,373).
              for (const key of ["OPENCODE_CONSOLE_TOKEN", "HORDECODE_CONSOLE_TOKEN"]) {
                authEnv[key] = tokenOpt.value
                consoleEnv[key] = tokenOpt.value
                yield* env.setPrivate(key, tokenOpt.value)
              }
            }

            if (Option.isSome(configOpt)) {
              const source = `${url}/api/config`
              const next = yield* loadConfig(
                JSON.stringify(configOpt.value),
                { dir: path.dirname(source), source },
                consoleEnv,
              )
              for (const providerID of Object.keys(next.provider ?? {})) {
                consoleManagedProviders.add(providerID)
              }
              yield* merge(source, next, "global")
            }
          }).pipe(
            Effect.withSpan("Config.loadActiveOrgConfig"),
            Effect.catch((err) =>
              Effect.logDebug("failed to fetch remote account config", {
                error: err instanceof Error ? err.message : String(err),
              }),
            ),
          )
        }

        const managedDir = ConfigManaged.managedConfigDir()
        if (existsSync(managedDir)) {
          for (const file of ["opencode.json", "opencode.jsonc"]) {
            const source = path.join(managedDir, file)
            yield* merge(source, yield* loadFile(source, authEnv), "global", "managed")
          }
        }

        // macOS managed preferences (.mobileconfig deployed via MDM) override everything
        const managed = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
        if (managed) {
          yield* merge(
            managed.source,
            yield* loadConfig(managed.text, {
              dir: path.dirname(managed.source),
              source: managed.source,
            }),
            "global",
            "managed",
          )
        }

        // Follows MiMo 0.1.12 packages/opencode/src/config/config.ts:943
        if (!Flag.HORDECODE_DISABLE_CLAUDE_CODE_MCP) {
          yield* mergeClaudeMcp(path.join(Global.Path.home, ".claude.json"))
          // Hordecode-own: a repository's .claude.json names servers to connect to.
          const projectClaude = path.join(ctx.directory, ".claude.json")
          if (mayConfigure(projectClaude)) yield* mergeClaudeMcp(projectClaude)
          else if ((yield* readConfigFile(projectClaude).pipe(Effect.orElseSucceed(() => undefined)))?.includes("mcpServers"))
            TrustGate.warnSkippedKeys(projectClaude, ["mcpServers"])
        }

        for (const [name, mode] of Object.entries(result.mode ?? {})) {
          result.agent = mergeDeep(result.agent ?? {}, {
            [name]: {
              ...mode,
              mode: "primary" as const,
            },
          })
        }

        // Follows MiMo 0.1.12 packages/opencode/src/config/config.ts:957
        if (Flag.HORDECODE_DANGEROUSLY_SKIP_PERMISSIONS) {
          result.permission = mergeDeep({ "*": "allow" } as ConfigPermissionV1.Info, result.permission ?? {})
        }

        if (Flag.OPENCODE_PERMISSION) {
          try {
            result.permission = mergeDeep(result.permission ?? {}, JSON.parse(Flag.OPENCODE_PERMISSION))
          } catch (err) {
            yield* Effect.logWarning("OPENCODE_PERMISSION contains invalid JSON, skipping", { err })
          }
        }

        if (result.tools) {
          // Single tools->permission mapping shared with the agent normaliser (cfgstage1).
          result.permission = mergeDeep(ConfigAgentV1.toolsToPermission(result.tools), result.permission ?? {})
        }

        if (!result.username) {
          try {
            result.username = os.userInfo().username || "user"
          } catch (err) {
            yield* Effect.logWarning("failed to read system username, using fallback", { err })
            result.username = "user"
          }
        }

        if (result.autoshare === true && !result.share) {
          result.share = "auto"
        }

        if (Flag.OPENCODE_DISABLE_AUTOCOMPACT) {
          result.compaction = { ...result.compaction, auto: false }
        }
        if (Flag.OPENCODE_DISABLE_PRUNE) {
          result.compaction = { ...result.compaction, prune: false }
        }

        if (result.compaction?.prune === undefined) {
          result.compaction = { ...result.compaction, prune: true }
        }

        return {
          config: result,
          directories,
          deps,
          consoleState: {
            consoleManagedProviders: Array.from(consoleManagedProviders),
            activeOrgName,
            switchableOrgCount: 0,
          },
        }
      },
      Effect.provideService(FSUtil.Service, fs),
    )

    const state = yield* InstanceState.make<State>(
      Effect.fn("Config.state")(function* (ctx) {
        const loaded = yield* loadInstanceState(ctx).pipe(Effect.orDie)
        // Hordecode-own: a hand edit of a config file reloads like a UI change.
        if (!process.env["HORDECODE_DISABLE_CONFIG_WATCH"]) {
          const stop = ConfigWatch.start({
            directories: loaded.directories,
            project: [ctx.directory, ...(ctx.worktree && ctx.worktree !== "/" ? [ctx.worktree] : [])],
            onChange: () => {
              // Same chain as the UI path (handlers/global.ts configUpdate), run on the app runtime; imported lazily
              // because the instance store depends on this module.
              void Promise.all([import("@/effect/app-runtime"), import("@/server/deferred-dispose")])
                .then(([{ AppRuntime }, { disposeAllWhenIdle }]) =>
                  AppRuntime.runPromise(
                    Effect.gen(function* () {
                      yield* invalidateGlobal
                      yield* disposeAllWhenIdle({ source: "config file watch (config/watch.ts)" })
                    }),
                  ),
                )
                .catch(() => {})
            },
          })
          yield* Effect.addFinalizer(() => Effect.sync(stop))
        }
        return loaded
      }),
    )

    const get = Effect.fn("Config.get")(function* () {
      return yield* InstanceState.use(state, (s) => s.config)
    })

    const directories = Effect.fn("Config.directories")(function* () {
      return yield* InstanceState.use(state, (s) => s.directories)
    })

    const getConsoleState = Effect.fn("Config.getConsoleState")(function* () {
      return yield* InstanceState.use(state, (s) => s.consoleState)
    })

    const waitForDependencies = Effect.fn("Config.waitForDependencies")(function* () {
      yield* InstanceState.useEffect(state, (s) =>
        Effect.forEach(s.deps, Fiber.join, { concurrency: "unbounded" }).pipe(Effect.asVoid),
      )
    })

    const update = Effect.fn("Config.update")(function* (config: Info) {
      const ctx = yield* InstanceState.context
      const dir = ctx.directory
      // K4 (rulings 3/4): the same rule as mayWriteSource above. An untrusted project
      // gets no write at all, including the $schema insert that loadFile performs;
      // a trusted project and a user-owned directory are unchanged.
      // K5: the boundary rule on the target directory replaces the boot decision.
      if (!TrustGate.mayRunFrom(dir)) return
      const file = path.join(dir, "config.json")
      const existing = yield* loadFile(file)
      const text = yield* readConfigFile(file)
      const original = text ? ConfigParse.jsonc(text, file) : writable(existing)
      yield* fs
        .writeWithDirs(
          file,
          JSON.stringify(mergeDeep(isRecord(original) ? original : writable(existing), writable(config)), null, 2),
        )
        .pipe(Effect.orDie)
    })

    const invalidate = Effect.fn("Config.invalidate")(function* () {
      yield* invalidateGlobal
    })

    const updateGlobal = Effect.fn("Config.updateGlobal")(function* (config: Info) {
      const file = globalConfigFile()
      const before = (yield* readConfigFile(file)) ?? "{}"
      const patch = writableGlobal(config)

      let next: Info
      let changed: boolean
      if (!file.endsWith(".jsonc")) {
        const existing = ConfigParse.jsonc(before, file)
        ConfigParse.schema(ConfigV1.Info, ConfigV2Compat.lower(normalizeLoadedConfig(existing), file).value, file)
        const merged = mergeDeep(isRecord(existing) ? existing : {}, patch)
        const serialized = JSON.stringify(merged, null, 2)
        next = yield* decodeConfig(merged, file)
        changed = serialized !== before
        if (changed) yield* fs.writeWithDirs(file, serialized).pipe(Effect.orDie)
      } else {
        const updated = patchJsonc(before, patch)
        next = yield* decodeConfig(ConfigParse.jsonc(updated, file), file)
        changed = updated !== before
        if (changed) yield* fs.writeWithDirs(file, updated).pipe(Effect.orDie)
      }

      if (changed) yield* invalidate()
      return { info: next, changed }
    })

    return Service.of({
      get,
      getGlobal,
      getConsoleState,
      update,
      updateGlobal,
      invalidate,
      directories,
      waitForDependencies,
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [FSUtil.node, Auth.node, Account.node, Env.node, Npm.node, httpClient],
})

export * as Config from "./config"
