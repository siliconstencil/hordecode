export * as TuiConfig from "./tui"

import path from "path"
import { mergeDeep, unique } from "remeda"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Cause, Context, Effect, Fiber, Layer } from "effect"
import { ConfigParse } from "@/config/parse"
import * as ConfigPaths from "@/config/paths"
import { migrateTuiConfig } from "./tui-migrate"
import { resolveHostAttentionSoundPaths } from "./tui-host-attention"
import { Flag } from "@opencode-ai/core/flag/flag"
import { isRecord } from "@opencode-ai/tui/util/record"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { CurrentWorkingDirectory } from "./tui-cwd"
import { ConfigPlugin } from "@/config/plugin"
import { TrustGate } from "@/project/trust-gate"
import { findUnknownKeysOf } from "./unknown-keys"
import { TuiKeybind } from "@opencode-ai/tui/config/keybind"
import { InstallationLocal, OpenCodePluginApiVersion } from "@opencode-ai/core/installation/version"
import { makeRuntime } from "@opencode-ai/core/effect/runtime"
import { Filesystem } from "@/util/filesystem"
import { ConfigVariable } from "@/config/variable"
import { Npm } from "@opencode-ai/core/npm"
import { FormatError, FormatUnknownError } from "@/cli/error"
import { TuiConfig } from "@opencode-ai/tui/config"

export const Info = TuiConfig.Info
export type Info = TuiConfig.Info

type Acc = {
  result: Info
  plugin_origins: ConfigPlugin.Origin[]
}

export type Resolved = TuiConfig.Resolved

export type HostMetadata = {
  plugin_origins?: ConfigPlugin.Origin[]
}

export interface Interface {
  readonly get: () => Effect.Effect<Resolved>
  readonly pluginOrigins: () => Effect.Effect<ConfigPlugin.Origin[]>
  readonly waitForDependencies: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/TuiConfig") {}

function pluginScope(file: string, worktree: string): ConfigPlugin.Scope {
  // K3: the project boundary is the resolved worktree root, not cwd. The tui config
  // walk reaches the worktree root while cwd may be a subdirectory; that file is
  // project content and must not be relabelled global to slip past the trust filter.
  if (Filesystem.contains(worktree, file)) return "local"
  // K4 (ruling 1): above the worktree, only a user-owned source is global. Everything
  // else above a worktree is project-adjacent content and is gated as local.
  return TrustGate.isUserOwned(file) ? "global" : "local"
}

function normalize(raw: Record<string, unknown>) {
  const data = { ...raw }
  if (!("tui" in data)) return data
  if (!isRecord(data.tui)) {
    delete data.tui
    return data
  }

  const tui = data.tui
  delete data.tui
  return {
    ...tui,
    ...data,
  }
}

function dropUnknownKeybinds(input: Record<string, unknown>) {
  if (!isRecord(input.keybinds)) return input

  const invalid = TuiKeybind.unknownKeys(input.keybinds)
  if (!invalid.length) return input

  return {
    ...input,
    keybinds: Object.fromEntries(Object.entries(input.keybinds).filter(([key]) => !invalid.includes(key))),
  }
}

const loadState = Effect.fn("TuiConfig.loadState")(function* (ctx: { directory: string; worktree?: string }) {
  // K3: use the project's worktree root, the same boundary the trust gate resolves,
  // so a tui.json at that root is scoped local from any subdirectory cwd.
  // K4 (ruling 6): the boundary is the real path, matching the trust key and store.
  const worktree = Filesystem.resolve(ctx.worktree ?? TrustGate.resolveWorktree(ctx.directory))
  // K5: project writes use the one boundary rule on the target directory. The TUI
  // thread never boots an instance, so mayRunFrom reads the shared store instead of a
  // boot decision. A trusted subdirectory writes; an ancestor outside every trusted
  // root does not. No scope label is consulted.
  const mayWrite = (target: string) => TrustGate.mayRunFrom(target)
  const afs = yield* FSUtil.Service
  let appliedOrder = 0
  // Hordecode-own: what the person should know about these files; the screen shows it after the start. opencode
  // 1.19.6 and 2.5.0 only log a file they skip and drop an unknown setting without a word.
  const problems: string[] = []

  const resolvePlugins = (config: Info, configFilepath: string): Effect.Effect<Info> =>
    Effect.gen(function* () {
      const plugins = config.plugin
      if (!plugins) return config
      return {
        ...config,
        plugin: yield* Effect.forEach(plugins, (plugin) =>
          Effect.promise(() => ConfigPlugin.resolvePluginSpec(plugin as ConfigPlugin.Origin["spec"], configFilepath)),
        ),
      }
    })

  const load = (text: string, configFilepath: string): Effect.Effect<Info> =>
    Effect.gen(function* () {
      // Hordecode-own: an untrusted project file gets no environment value and no file content.
      const refused: string[] = []
      const custom = Flag.HORDECODE_TUI_CONFIG ?? Flag.OPENCODE_TUI_CONFIG
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute({
          text,
          type: "path",
          path: configFilepath,
          missing: "empty",
          confine:
            configFilepath === custom || TrustGate.mayRunFrom(configFilepath)
              ? undefined
              : { refused: (token) => refused.push(token) },
        }),
      )
      if (refused.length) TrustGate.warnSkippedKeys(configFilepath, refused)
      const data = ConfigParse.jsonc(expanded, configFilepath)
      if (!isRecord(data)) return {} as Info
      // Flatten a nested "tui" key so users who wrote `{ "tui": { ... } }` inside tui.json
      // (mirroring the old opencode.json shape) still get their settings applied.
      const flat = normalize(data)
      for (const key of findUnknownKeysOf(Info, flat))
        problems.push(
          `${path.basename(configFilepath)}: unknown key "${key.path}"${key.suggestion ? ` (did you mean "${key.suggestion}"?)` : ""}`,
        )
      const normalized = dropUnknownKeybinds(flat)
      const parsed = ConfigParse.schema(Info, normalized, configFilepath)
      const validated = parsed.attention?.sounds
        ? {
            ...parsed,
            attention: {
              ...parsed.attention,
              sounds: resolveHostAttentionSoundPaths(path.dirname(configFilepath), parsed.attention.sounds),
            },
          }
        : parsed
      return yield* resolvePlugins(validated, configFilepath)
    }).pipe(
      // catchCause (not tapErrorCause + orElseSucceed) because JSONC parsing and validation
      // can sync-throw — those become defects, which orElseSucceed wouldn't catch.
      Effect.catchCause((cause) => {
        const reason = FormatError(Cause.squash(cause)) ?? FormatUnknownError(Cause.squash(cause))
        // The log keeps the full reason; it can hold the whole file. The screen gets the lines that name the fault.
        const detail = (reason.split("--- Errors ---").pop() ?? reason)
          .split("\n")
          .map((line) => line.replace(/^\s*\u21b3\s*/, "").trim())
          .filter((line) => line && !line.includes(configFilepath) && !line.startsWith("---") && line !== "^")
          .slice(0, 2)
          .join("; ")
        problems.push(`None of the settings in ${configFilepath} are used${detail ? `: ${detail}` : ""}`)
        return Effect.logWarning("skipping invalid tui config", { path: configFilepath, reason }).pipe(
          Effect.as({} as Info),
        )
      }),
    )

  const loadFile = (filepath: string): Effect.Effect<Info> =>
    Effect.gen(function* () {
      // Silent-swallow non-NotFound read errors (perms, EISDIR, IO) → log + skip.
      // Matches how parse/schema/plugin failures in load() are handled — every
      // broken-config path degrades gracefully rather than crashing TUI startup.
      const text = yield* afs.readFileStringSafe(filepath).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to read tui config", {
            path: filepath,
            reason: FormatError(Cause.squash(cause)) ?? FormatUnknownError(Cause.squash(cause)),
          }).pipe(Effect.as(undefined)),
        ),
      )
      if (!text) return {} as Info
      yield* Effect.logInfo("loading tui config", { path: filepath })
      return yield* load(text, filepath)
    })

  const mergeFile = (acc: Acc, file: string) =>
    Effect.gen(function* () {
      const data = yield* loadFile(file)
      if (Object.keys(data).length) {
        appliedOrder += 1
        yield* Effect.logInfo("applying tui config", { path: file, order: appliedOrder })
      }
      acc.result = mergeDeep(acc.result, data)
      if (!data.plugin?.length) return

      const scope = pluginScope(file, worktree)
      const plugins = ConfigPlugin.deduplicatePluginOrigins([
        ...acc.plugin_origins,
        ...data.plugin.map((spec) => ({ spec: spec as ConfigPlugin.Origin["spec"], scope, source: file })),
      ])
      acc.result = {
        ...acc.result,
        plugin: plugins.map((item) => item.spec),
      }
      acc.plugin_origins = plugins
    })

  // Every config dir we may read from: global config dir, any `.opencode` or
  // `.hordecode` folders between cwd and home, and OPENCODE_CONFIG_DIR.
  const directories = yield* ConfigPaths.directories(ctx.directory)
  // K4 (ruling 4): migration writes only files the gate allows.
  // K5: the migration rewrites the files in the directory holding each opencode.json,
  // so the boundary rule is asked about that directory, not the file.
  yield* Effect.promise(() =>
    migrateTuiConfig({ directories, cwd: ctx.directory, mayWrite: (file) => mayWrite(path.dirname(file)) }),
  )

  const projectFiles = Flag.HORDECODE_DISABLE_PROJECT_CONFIG || Flag.OPENCODE_DISABLE_PROJECT_CONFIG
    ? []
    : yield* ConfigPaths.files("tui", ctx.directory)

  const acc: Acc = {
    result: {},
    plugin_origins: [],
  }

  // 1. Global tui config (lowest precedence).
  for (const file of ConfigPaths.fileInDirectory(Global.Path.config, "tui")) {
    yield* mergeFile(acc, file)
  }

  // 2. Explicit TUI config override, if set. HORDECODE_TUI_CONFIG takes
  // precedence over OPENCODE_TUI_CONFIG so the Hordecode-named flag wins on
  // the same code path.
  const customTuiConfig = Flag.HORDECODE_TUI_CONFIG ?? Flag.OPENCODE_TUI_CONFIG
  if (customTuiConfig) {
    yield* mergeFile(acc, customTuiConfig)
    yield* Effect.logDebug("loaded custom tui config", { path: customTuiConfig })
  }

  // 3. Project tui files, applied root-first so the closest file wins.
  for (const file of projectFiles) {
    yield* mergeFile(acc, file)
  }

  // 4. `.opencode` / `.hordecode` directories (and the explicit CONFIG_DIR)
  // discovered while walking up the tree. `.hordecode` dirs come after
  // `.opencode` in the list, so they merge later and win on conflict. Also
  // returned below so callers can install plugin dependencies from each
  // location. HORDECODE_CONFIG_DIR takes precedence over OPENCODE_CONFIG_DIR.
  const customConfigDir = Flag.HORDECODE_CONFIG_DIR ?? Flag.OPENCODE_CONFIG_DIR
  const dirs = unique(directories).filter(
    (dir) => dir.endsWith(".opencode") || dir.endsWith(".hordecode") || dir === customConfigDir,
  )

  for (const dir of dirs) {
    if (!dir.endsWith(".opencode") && !dir.endsWith(".hordecode") && dir !== customConfigDir) continue
    for (const file of ConfigPaths.fileInDirectory(dir, "tui")) {
      yield* mergeFile(acc, file)
    }
  }

  const result = TuiConfig.resolve(
    {
      ...acc.result,
    },
    {
      terminalSuspend: process.platform !== "win32",
    },
  )

  return {
    config: problems.length ? { ...result, problems } : result,
    pluginOrigins: acc.plugin_origins,
    // K4 (ruling 4): the install list is the same gate: a project directory is
    // dropped while untrusted, a user-owned directory is kept.
    // K5: mayWrite is the boundary rule on each install directory.
    dirs: result.plugin?.length ? dirs.filter(mayWrite) : [],
  }
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const directory = yield* CurrentWorkingDirectory
    const npm = yield* Npm.Service
    const data = yield* loadState({ directory })
    const deps = yield* Effect.forEach(
      data.dirs,
      (dir) =>
        npm
          .install(dir, {
            add: [
              {
                name: "@opencode-ai/plugin",
                version: OpenCodePluginApiVersion,
              },
            ],
          })
          .pipe(Effect.forkScoped),
      {
        concurrency: "unbounded",
      },
    )

    const get = Effect.fn("TuiConfig.get")(() => Effect.succeed(data.config))
    const pluginOrigins = Effect.fn("TuiConfig.pluginOrigins")(() => Effect.succeed(data.pluginOrigins))

    const waitForDependencies = Effect.fn("TuiConfig.waitForDependencies")(() =>
      Effect.forEach(deps, Fiber.join, { concurrency: "unbounded" }).pipe(Effect.ignore(), Effect.asVoid),
    )
    return Service.of({ get, pluginOrigins, waitForDependencies })
  }).pipe(Effect.withSpan("TuiConfig.layer")),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Npm.node, FSUtil.node] })

const { runPromise } = makeRuntime(Service, AppNodeBuilder.build(node))

export async function waitForDependencies() {
  await runPromise((svc) => svc.waitForDependencies())
}

export async function get() {
  return runPromise((svc) => svc.get())
}

export async function pluginOrigins() {
  return runPromise((svc) => svc.pluginOrigins())
}
