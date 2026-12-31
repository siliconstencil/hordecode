export * as Config from "./config"

import { makeLocationNode } from "./effect/app-node"
import path from "path"
import { realpathSync } from "fs"
import { trustedRoots } from "./config/gated"
import { inTrustedCheckout } from "./config/trusted-checkout"
import { ConfigUntrusted } from "./config/untrusted"
import { type ParseError, parse } from "jsonc-parser"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { ZodOverride } from "./util/effect-zod"
import { Permission } from "@opencode-ai/schema/permission"
import { FSUtil } from "./fs-util"
import { Global } from "./global"
import { Location } from "./location"
import { Policy } from "./policy"
import { AbsolutePath } from "./schema"
import { ConfigAgent } from "./config/agent"
import { ConfigAttachments } from "./config/attachments"
import { ConfigDiscovery } from "./config/discovery"
import { ConfigCompaction } from "./config/compaction"
// Managed settings are an input of the V1 runtime loader too.
import { ConfigManaged } from "./config/managed"

// Pre-decoded empty compaction config carrying the schema-level defaults
// (max_context + prune). Used as the decode default for the whole `compaction`
// block so both the runner and subagent overflow paths see the same defaults
// even when no `compaction` block is present in any config file.
const compactionDefaults = Schema.decodeUnknownSync(ConfigCompaction.Info)({})
import { ConfigCommand } from "./config/command"
import { ConfigExperimental } from "./config/experimental"
import { ConfigFormatter } from "./config/formatter"
import { ConfigLSP } from "./config/lsp"
import { ConfigMCP } from "./config/mcp"
import { ConfigPlugin } from "./config/plugin"
import { ConfigProvider } from "./config/provider"
import { ConfigReference } from "./config/reference"
import { ConfigToolOutput } from "./config/tool-output"
import { ConfigWatcher } from "./config/watcher"
import { ConfigV1 } from "./v1/config/config"
import { ConfigMigrateV1 } from "./v1/config/migrate"

export class Info extends Schema.Class<Info>("Config.Info")({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.String.pipe(Schema.optional).annotate({
    description: "Default shell to use for terminal and shell tool execution",
  }),
  model: Schema.String.pipe(Schema.optional).annotate({
    description: "Default model to use when no session or agent model is selected",
  }),
  default_agent: Schema.String.pipe(Schema.optional).annotate({
    description: "Default primary agent to use when no session agent is selected",
  }),
  autoupdate: Schema.Union([Schema.Boolean, Schema.Literal("notify")])
    .pipe(Schema.optional)
    .annotate({
      description: "Automatically update or notify when a new version is available",
    }),
  share: Schema.Literals(["manual", "auto", "disabled"]).pipe(Schema.optional).annotate({
    description: "Control whether sessions may be shared manually, automatically, or not at all",
  }),
  enterprise: Schema.Struct({
    url: Schema.String.pipe(Schema.optional),
  })
    .pipe(Schema.optional)
    .annotate({
      description: "Enterprise sharing service configuration",
    }),
  username: Schema.String.pipe(Schema.optional).annotate({
    description: "Username displayed in conversations and used for telemetry identity",
  }),
  permissions: Permission.Ruleset.pipe(Schema.optional).annotate({
    description: "Ordered tool permission rules applied to agent tool use",
  }),
  agents: Schema.Record(Schema.String, Schema.Any).pipe(Schema.optional).annotate({
    description: "Named built-in agent overrides and custom agent definitions",
  }),
  snapshots: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Enable snapshots used for undo and revert behavior",
  }),
  watcher: ConfigWatcher.Info.pipe(Schema.optional).annotate({
    description: "Filesystem watcher configuration",
  }),
  formatter: ConfigFormatter.Info.pipe(Schema.optional).annotate({
    description: "Enable built-in formatters or configure formatter overrides",
  }),
  lsp: ConfigLSP.Info.pipe(Schema.optional).annotate({
    description: "Enable built-in language servers or configure server overrides",
  }),
  attachments: ConfigAttachments.Info.pipe(Schema.optional).annotate({
    description: "Attachment processing configuration",
  }),
  tool_output: ConfigToolOutput.Info.pipe(Schema.optional).annotate({
    description: "Tool output truncation thresholds",
  }),
  mcp: ConfigMCP.Info.pipe(Schema.optional).annotate({
    description: "MCP server configuration",
  }),
  compaction: ConfigCompaction.Info.pipe(
    Schema.optional,
    // Surface the compaction defaults even when no `compaction` block is present,
    // so the runner and subagent overflow paths agree at the default window.
    Schema.withDecodingDefault(Effect.succeed(compactionDefaults)),
  ).annotate({
    description: "Conversation compaction behavior",
  }),
  skills: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description: "Additional paths or URLs to discover skills from",
  }),
  commands: Schema.Record(Schema.String, ConfigCommand.Info).pipe(Schema.optional).annotate({
    description: "Named slash command definitions",
  }),
  instructions: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description: "Additional paths or URLs supplying ambient instructions",
  }),
  references: ConfigReference.Info.pipe(Schema.optional).annotate({
    description: "Named local directories or Git repositories available as external context",
  }),
  plugins: ConfigPlugin.Plugins.pipe(Schema.optional).annotate({
    description: "Ordered external plugin packages to load",
  }),
  experimental: ConfigExperimental.Experimental.pipe(Schema.optional),
  providers: Schema.Record(Schema.String, ConfigProvider.Info).pipe(Schema.optional),
}) {}

export class Document extends Schema.Class<Document>("Config.Document")({
  type: Schema.Literal("document"),
  path: Schema.String.pipe(Schema.optional),
  info: Info,
}) {}

export class Directory extends Schema.Class<Directory>("Config.Directory")({
  type: Schema.Literal("directory"),
  path: AbsolutePath,
}) {}

export type Entry = Document | Directory

/** Documents a repository wrote, as opposed to the user's own files and environment. */
export const projectDocuments = new WeakSet<Document>()

export function latest<K extends keyof Info>(entries: readonly Entry[], key: K): Info[K] | undefined {
  return entries
    .filter((entry): entry is Document => entry.type === "document")
    .findLast((entry) => entry.info[key] !== undefined)?.info[key]
}

export interface Interface {
  /** Returns location config documents and supplemental directories from lowest to highest priority. */
  readonly entries: () => Effect.Effect<Entry[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/Config") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const location = yield* Location.Service
    const policy = yield* Policy.Service
    const decodeOptions = { errors: "all", onExcessProperty: "ignore", propertyOrder: "original" } as const
    const decodeInfo = Schema.decodeUnknownOption(Info, decodeOptions)
    const decodeV1Info = Schema.decodeUnknownOption(ConfigV1.Info, decodeOptions)

    // Split reading from decoding so an inline env config can reuse the same
    // JSONC parse and V1 migration path without a file on disk.
    // Hordecode-own: a repository file outside every trusted root loses its provider routing fields before it is
    // decoded (./config/untrusted.ts).
    const real = (target: string) => {
      try {
        return realpathSync(target)
      } catch {
        return path.resolve(target)
      }
    }
    const under = (target: string, roots: (string | undefined)[]) =>
      roots
        .filter((root): root is string => !!root)
        .map(real)
        .some((root) => real(target) === root || real(target).startsWith(root + path.sep))
    const isUserFile = (target: string) =>
      under(target, [
        global.config,
        path.join(global.home, ".hordecode"),
        path.join(global.home, ".opencode"),
        ConfigDiscovery.envDirectory(),
        ConfigDiscovery.envFile(),
        ConfigManaged.managedConfigDir(),
      ])
    const restrict = (input: unknown, filepath: string | undefined) => {
      // No path is environment content; a managed preference names a source that is not a file.
      if (filepath === undefined || !path.isAbsolute(filepath) || isUserFile(filepath)) return { input, dropped: [] }
      if (under(filepath, trustedRoots())) return { input, dropped: [] }
      if (inTrustedCheckout(filepath, trustedRoots(), path.join(global.data, "worktree")))
        return { input: ConfigUntrusted.withoutCode(input), dropped: [] }
      if (ConfigMigrateV1.isV1(input)) {
        const clean = ConfigUntrusted.sanitize(input)
        const denied = ConfigUntrusted.denials(clean.floors)
        const config = Object.keys(denied).length ? { ...(clean.config as object), permission: denied } : clean.config
        return { input: config, dropped: clean.dropped }
      }
      const clean = ConfigUntrusted.sanitizeV2(input)
      return { input: clean.config, dropped: clean.dropped }
    }

    const loadText = Effect.fnUntraced(function* (text: string, filepath?: string) {
      const errors: ParseError[] = []
      const parsed: unknown = parse(text, errors, { allowTrailingComma: true })
      if (errors.length) return
      const { input, dropped } = restrict(parsed, filepath)
      if (dropped.length)
        yield* Effect.logWarning("ignoring keys of an untrusted config", { source: filepath, keys: dropped.join() })

      const info = Option.getOrUndefined(
        ConfigMigrateV1.isV1(input)
          ? decodeV1Info(input).pipe(Option.map(ConfigMigrateV1.migrate), Option.flatMap(decodeInfo))
          : decodeInfo(input),
      )
      if (!info) return
      return new Document({ type: "document", ...(filepath === undefined ? {} : { path: filepath }), info })
    })

    const loadFile = Effect.fnUntraced(function* (filepath: string) {
      const text = yield* fs.readFileStringSafe(filepath)
      if (!text) return
      return yield* loadText(text, filepath)
    })

    const loadDirectory = Effect.fnUntraced(function* (directory: AbsolutePath, names?: readonly string[]) {
      // Pair the file set to the directory: a `.opencode` project dir carries only the
      // opencode compat names, a `.hordecode` dir only the primary names, any other dir
      // (global config dir) both, matching the V1 runtime loader exactly. An explicit
      // env config directory always carries both families.
      return [
        ...(yield* Effect.forEach(names ?? ConfigDiscovery.namesForDirectory(directory), (file) =>
          loadFile(path.join(directory, file)),
        ).pipe(Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)))),
        new Directory({ type: "directory", path: directory }),
      ]
    })

    const globalDirectory = AbsolutePath.make(global.config)
    const locationIsGlobal = path.resolve(location.directory) === path.resolve(global.config)
    // Read configuration once when this location opens. Later calls reuse these
    // values until the location is reopened.
    const discovered = locationIsGlobal
      ? []
      : yield* fs
          .up({
            targets: [".hordecode", ".opencode", ...ConfigDiscovery.names.toReversed()],
            start: location.directory,
            stop: location.project.directory,
          })
          .pipe(Effect.orDie)
    const projectDirectories = discovered
      .filter((item) => path.basename(item) === ".hordecode" || path.basename(item) === ".opencode")
      .toReversed()
      .map((directory) => AbsolutePath.make(directory))
      // Hordecode-own: an untrusted project's directory would add agents, commands and plugins.
      .filter((directory) => isUserFile(directory) || under(directory, trustedRoots()))
    // An explicit env config directory behaves like the V1 CONFIG_DIR. It is
    // appended after the project directories (unless already present) and always carries
    // both families.
    const envDirectory = ConfigDiscovery.envDirectory()
    const directoryPaths =
      envDirectory &&
      ![global.config, ...projectDirectories].some(
        (directory) => path.resolve(directory) === path.resolve(envDirectory),
      )
        ? [...projectDirectories, envDirectory]
        : projectDirectories
    const directories = [
      {
        path: globalDirectory,
        // The global directory also carries config.json, below both families.
        names: ConfigDiscovery.globalNames,
      },
      ...directoryPaths.map((directory) => ({
        path: AbsolutePath.make(directory),
        names:
          envDirectory && path.resolve(directory) === path.resolve(envDirectory)
            ? ConfigDiscovery.names
            : undefined,
      })),
    ]
    // A config closer to the opened directory should win over one higher up.
    // Search starts nearby, so reverse the results before applying them.
    const directPaths = discovered.filter((item) => path.basename(item) !== ".hordecode" && path.basename(item) !== ".opencode").toReversed()
    const direct = yield* Effect.forEach(directPaths, loadFile).pipe(
      Effect.orDie,
      Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)),
    )
    const supplementary = yield* Effect.forEach(directories, (directory) =>
      loadDirectory(directory.path, directory.names),
    ).pipe(Effect.orDie)
    // The four non-default inputs follow ConfigDiscovery.inputOrder, lowest
    // priority first: env file below project files, env directory above them, inline
    // content above every directory, managed settings last
    // (packages/opencode/src/config/config.ts:646-808).
    const envFile = ConfigDiscovery.envFile()
    const envFileDocument = envFile ? yield* loadFile(envFile).pipe(Effect.orDie) : undefined
    const envContent = ConfigDiscovery.envContent()
    const envContentDocument = envContent ? yield* loadText(envContent) : undefined
    const managed = yield* Effect.forEach(ConfigDiscovery.families.opencode, (file) =>
      loadFile(path.join(ConfigManaged.managedConfigDir(), file)),
    ).pipe(
      Effect.orDie,
      Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)),
    )
    // The runtime loader applies macOS managed preferences after the managed
    // directory and through the same helper (packages/opencode/src/config/config.ts:810-822),
    // so the location loader does too. The helper is a no-op off macOS.
    const managedPreferences = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
    const managedPreferencesDocument = managedPreferences
      ? yield* loadText(managedPreferences.text, managedPreferences.source)
      : undefined
    // Hordecode-own: documents a repository wrote are marked for the credential guard of the provider plugin.
    const asProject = <T extends Entry>(entry: T): T => {
      if (entry.type === "document" && entry.path !== undefined && !isUserFile(entry.path)) projectDocuments.add(entry)
      return entry
    }
    // Apply general settings first and more specific settings last:
    // global config, env file, project files, then `.hordecode` and `.opencode` files
    // (hordecode takes precedence), env content, managed settings, and managed preferences.
    const configs = [
      ...(supplementary[0] ?? []),
      ...(envFileDocument ? [envFileDocument] : []),
      ...direct.map(asProject),
      ...supplementary.slice(1).flat().map(asProject),
      ...(envContentDocument ? [envContentDocument] : []),
      ...managed,
      ...(managedPreferencesDocument ? [managedPreferencesDocument] : []),
    ]
    // Rules use the opposite order so a user-global rule can override a
    // repository rule. Statement order inside each file stays unchanged.
    yield* policy.load(
      configs
        .filter((config): config is Document => config.type === "document")
        .toReversed()
        .flatMap((config) => config.info.experimental?.policies ?? []),
    )

    return Service.of({
      entries: Effect.fn("Config.entries")(function* () {
        return configs
      }),
    })
  }),
)

export const locationLayer = layer.pipe(Layer.provideMerge(Policy.locationLayer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Global.node, Location.node, Policy.node],
})
