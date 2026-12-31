import { reason, reportLoadProblem } from "@/config/load-problems"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import type {
  Hooks,
  PluginInput,
  Plugin as PluginInstance,
  PluginModule,
  WorkspaceAdapter as PluginWorkspaceAdapter,
} from "@opencode-ai/plugin"
import type { HookEntry } from "@opencode-ai/core/plugin"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { Config } from "@/config/config"
import { TrustGate } from "@/project/trust-gate"
import { createOpencodeClient } from "@opencode-ai/sdk"
import { ServerAuth } from "@/server/auth"
import { CodexAuthPlugin } from "./openai/codex"
import { Session } from "@/session/session"
import { NamedError } from "@opencode-ai/core/util/error"
import { CopilotAuthPlugin } from "./github-copilot/copilot"
import { ModalPlugin } from "./modal/modal"
import { gitlabAuthPlugin as GitlabAuthPlugin } from "opencode-gitlab-auth"
import { PoeAuthPlugin } from "opencode-poe-auth"
import { CloudflareAIGatewayAuthPlugin, CloudflareWorkersAuthPlugin } from "./cloudflare"
import { AzureAuthPlugin } from "./azure"
import { DigitalOceanAuthPlugin } from "./digitalocean"
import { XaiAuthPlugin } from "./xai"
import { CerebrasPlugin } from "./cerebras"
import { SnowflakeCortexAuthPlugin } from "./snowflake-cortex"
import { CheckpointSplitoverPlugin } from "./checkpoint-splitover"
import { SubagentProgressCheckerPlugin } from "./subagent-progress-checker"
import { Effect, Layer, Context } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { errorMessage } from "@/util/error"
import { PluginLoader } from "./loader"
import { parsePluginSpecifier, readPluginId, readV1Plugin, resolvePluginId } from "./shared"
import { registerAdapter } from "@/control-plane/adapters"
import type { WorkspaceAdapter } from "@/control-plane/types"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstallationChannel } from "@opencode-ai/core/installation/version"
import { Glob } from "@opencode-ai/core/util/glob"
import path from "path"
import { pathToFileURL } from "url"

type State = {
  hooks: Hooks[]
  pluginNames: string[]
}

// Hook names that follow the (input, output) => Promise<void> trigger pattern
type TriggerName = {
  [K in keyof Hooks]-?: NonNullable<Hooks[K]> extends (input: any, output: any) => Promise<void> ? K : never
}[keyof Hooks]

export interface Interface {
  readonly trigger: <
    Name extends TriggerName,
    Input = Parameters<Required<Hooks>[Name]>[0],
    Output = Parameters<Required<Hooks>[Name]>[1],
  >(
    name: Name,
    input: Input,
    output: Output,
  ) => Effect.Effect<Output>
  readonly list: () => Effect.Effect<Hooks[]>
  readonly init: () => Effect.Effect<void>
  readonly reloadFileHooks: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Plugin") {}

export function experimentalWebSocketsEnabled(input: { enabled: boolean; channel?: string }) {
  return input.enabled || ["local", "dev", "beta"].includes(input.channel ?? InstallationChannel)
}

// Built-in plugins that are directly imported (not installed from npm)
function internalPlugins(flags: RuntimeFlags.Info): PluginInstance[] {
  return [
    // Temporary rollout: pre-release builds use WebSockets by default; releases require explicit opt-in.
    (input) =>
      CodexAuthPlugin(input, {
        experimentalWebSockets: experimentalWebSocketsEnabled({ enabled: flags.experimentalWebSockets }),
      }),
    CopilotAuthPlugin,
    ModalPlugin,
    GitlabAuthPlugin,
    PoeAuthPlugin,
    CloudflareWorkersAuthPlugin,
    CloudflareAIGatewayAuthPlugin,
    AzureAuthPlugin,
    DigitalOceanAuthPlugin,
    SnowflakeCortexAuthPlugin,
    XaiAuthPlugin,
    CerebrasPlugin,
    CheckpointSplitoverPlugin,
    SubagentProgressCheckerPlugin,
  ]
}

function isServerPlugin(value: unknown): value is PluginInstance {
  return typeof value === "function"
}

function getServerPlugin(value: unknown) {
  if (isServerPlugin(value)) return value
  if (!value || typeof value !== "object" || !("server" in value)) return
  if (!isServerPlugin(value.server)) return
  return value.server
}

function getLegacyPlugins(mod: Record<string, unknown>) {
  const seen = new Set<unknown>()
  const result: PluginInstance[] = []

  for (const entry of Object.values(mod)) {
    if (seen.has(entry)) continue
    seen.add(entry)
    const plugin = getServerPlugin(entry)
    if (!plugin) throw new TypeError("Plugin export is not a function")
    result.push(plugin)
  }

  return result
}

async function applyPlugin(
  load: PluginLoader.Loaded,
  input: PluginInput,
): Promise<{ hook: Hooks; pluginName: string } | undefined> {
  const plugin = readV1Plugin(load.mod, load.spec, "server", "detect")
  if (plugin) {
    await resolvePluginId(load.source, load.spec, load.target, readPluginId(plugin.id, load.spec), load.pkg)
    const pluginName = readPluginId(plugin.id, load.spec) ?? load.pkg?.pkg ?? load.spec
    const hook = await (plugin as PluginModule).server(input, load.options)
    return { hook, pluginName }
  }

  for (const server of getLegacyPlugins(load.mod)) {
    const fnName = (server as { name?: string }).name
    const pluginName = fnName && fnName !== "default" && fnName !== ""
      ? fnName
      : (load.pkg?.pkg ?? load.spec)
    const hook = await server(input, load.options)
    return { hook, pluginName }
  }

  return undefined
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const config = yield* Config.Service
    const flags = yield* RuntimeFlags.Service
    const pluginV2 = yield* PluginV2.Service

    const state = yield* InstanceState.make<State>(
      Effect.fn("Plugin.state")(function* (ctx) {
        const hooks: Hooks[] = []
        const pluginNames: string[] = []
        const bridge = yield* EffectBridge.make()

        function publishPluginError(message: string) {
          // The event is lost when no client listens yet, and `horde run` shows none of them.
          reportLoadProblem(message.split("\n")[0]!)
          bridge.fork(events.publish(Session.Event.Error, { error: new NamedError.Unknown({ message }).toObject() }))
        }

        const { Server } = yield* Effect.promise(() => import("../server/server"))

        const serverUrl = Server.url
        const client = createOpencodeClient({
          baseUrl: serverUrl?.toString() ?? "http://localhost:4096",
          directory: ctx.directory,
          headers: ServerAuth.headers(),
          ...(serverUrl ? {} : { fetch: async (...args) => Server.Default().app.fetch(...args) }),
        })
        const cfg = yield* config.get()
        const input: PluginInput = {
          client,
          project: ctx.project,
          worktree: ctx.worktree,
          directory: ctx.directory,
          experimental_workspace: {
            register(type: string, adapter: PluginWorkspaceAdapter) {
              registerAdapter(ctx.project.id, type, adapter as WorkspaceAdapter)
            },
          },
          get serverUrl(): URL {
            return Server.url ?? new URL("http://localhost:4096")
          },
          // @ts-expect-error
          $: typeof Bun === "undefined" ? undefined : Bun.$,
        }

        for (const plugin of flags.disableDefaultPlugins ? [] : internalPlugins(flags)) {
          const init = yield* Effect.tryPromise({
            try: () => plugin(input),
            catch: errorMessage,
          }).pipe(
            Effect.tapError((error) => Effect.logError("failed to load internal plugin", { name: plugin.name, error })),
            Effect.option,
          )
          if (init._tag === "Some") {
            hooks.push(init.value)
            pluginNames.push(plugin.name)
            const entry: HookEntry = {
              hook: init.value,
              pluginName: plugin.name,
              hookIDFor: (event) => `${plugin.name}#${event}`,
            }
            yield* pluginV2.registerHooks(entry)
          }
        }

        // K5: a plugin entry is a code origin; it loads iff mayRunFrom the config file
        // or plugin directory that named it. The scope label no longer decides.
        const plugins = flags.pure
          ? []
          : (cfg.plugin_origins ?? []).filter((origin) => {
              if (TrustGate.mayRunFrom(origin.source)) return true
              TrustGate.warnDenied(origin.source)
              return false
            })
        // K6 (ruling 4): removed the empty pure-mode if-block; the filter above already
        // yields [] under pure mode, so it had no effect.
        if (plugins.length) yield* config.waitForDependencies()

        const loaded = yield* Effect.promise(() =>
          PluginLoader.loadExternal({
            items: plugins,
            kind: "server",
            report: {
              start(candidate) {},
              missing(candidate, _retry, message) {},
              error(candidate, _retry, stage, error, resolved) {
                const spec = candidate.plan.spec
                const cause = error instanceof Error ? (error.cause ?? error) : error
                const message = stage === "load" ? errorMessage(error) : errorMessage(cause)

                if (stage === "install") {
                  const parsed = parsePluginSpecifier(spec)
                  publishPluginError(`Failed to install plugin ${parsed.pkg}@${parsed.version}: ${message}`)
                  return
                }

                if (stage === "compatibility") {
                  publishPluginError(`Plugin ${spec} skipped: ${message}`)
                  return
                }

                if (stage === "entry") {
                  publishPluginError(`Failed to load plugin ${spec}: ${message}`)
                  return
                }

                publishPluginError(`Failed to load plugin ${spec}: ${message}`)
              },
            },
          }),
        )
        for (const load of loaded) {
          if (!load) continue

          // Keep plugin execution sequential so hook registration and execution
          // order remains deterministic across plugin runs.
          const result = yield* Effect.tryPromise({
            try: () => applyPlugin(load, input),
            catch: (err) => {
              const message = errorMessage(err)
              return message
            },
          }).pipe(
            Effect.tapError((error) => {
              reportLoadProblem(`Plugin ${load.spec} could not be loaded: ${reason(error)}`)
              return Effect.logError("failed to load plugin", { path: load.spec, error })
            }),
            Effect.catch(() => Effect.succeed(undefined)),
            Effect.map((r) => (typeof r === "string" ? undefined : r)),
          )

          if (result) {
            hooks.push(result.hook)
            pluginNames.push(result.pluginName)
            const entry: HookEntry = {
              hook: result.hook,
              pluginName: result.pluginName,
              hookIDFor: (event: string) => `${result.pluginName}#${event}`,
            }
            yield* pluginV2.registerHooks(entry)
          }
        }

        // Notify plugins of current config
        for (const hook of hooks) {
          yield* Effect.tryPromise({
            //  upstream-parity bridge - v0.1.11 packages/opencode/src/plugin/index.ts:407 keeps (hook as any).config.
            try: () => Promise.resolve((hook as any).config?.(cfg)),
            catch: errorMessage,
          }).pipe(
            Effect.tapError((error) => Effect.logError("plugin config hook failed", { error })),
            Effect.ignore,
          )
        }

        const unsubscribe = yield* events.listen((event) => {
          if (event.location?.directory !== ctx.directory) return Effect.void
          return Effect.sync(() => {
            for (const hook of hooks) {
              //  upstream-parity bridge - v0.1.11 packages/opencode/src/plugin/index.ts:419 keeps the event payload as any.
              void hook["event"]?.({ event: { id: event.id, type: event.type, properties: event.data } as any })
            }
          })
        })
        yield* Effect.addFinalizer(() => unsubscribe)

        yield* Effect.addFinalizer(() =>
          Effect.forEach(
            pluginNames,
            (name) => pluginV2.clearHooks(name),
            { discard: true },
          ),
        )

        yield* Effect.addFinalizer(() =>
          Effect.forEach(
            hooks,
            (hook) =>
              Effect.tryPromise({
                try: () => Promise.resolve(hook.dispose?.()),
                catch: errorMessage,
              }).pipe(
                Effect.tapError((error) => Effect.logError("plugin dispose hook failed", { error })),
                Effect.ignore,
              ),
            { discard: true },
          ),
        )

        return { hooks, pluginNames }
      }),
    )

    // File hooks: load local hook scripts from {hook,hooks}/*.{js,ts}
    const fileHookState = yield* InstanceState.make<{ hooks: Hooks[] }>(
      Effect.fn("Plugin.fileHooks")(function* () {
        const hooks: Hooks[] = []
        // K5: each hook file is a code origin; it loads iff mayRunFrom its path.
        const dirs = (yield* config.directories()).filter((dir) => {
          if (TrustGate.mayRunFrom(dir)) return true
          TrustGate.warnDenied(dir)
          return false
        })

        for (const dir of dirs) {
          const matches = Glob.scanSync("{hook,hooks}/*.{js,ts}", { cwd: dir, absolute: true, dot: true, symlink: true })
          for (const match of matches) {
            if (!TrustGate.mayRunFrom(match)) {
              TrustGate.warnDenied(match)
              continue
            }
            const mod = yield* Effect.tryPromise({
              try: () => import(`${pathToFileURL(match).href}?v=${Date.now()}`),
              catch: (err) => err,
            }).pipe(
              Effect.tapError((err) => {
                reportLoadProblem(`Hook file ${match} could not be loaded: ${reason(errorMessage(err))}`)
                return Effect.logError("failed to load file hook", { path: match, error: errorMessage(err) })
              }),
              Effect.catch(() => Effect.succeed(undefined)),
            )
            if (!mod) continue
            const hookObj: Hooks = mod.default ?? mod
            if (hookObj && typeof hookObj === "object") {
              hooks.push(hookObj)
              yield* Effect.logDebug("loaded file hook", { path: match, name: path.basename(match, path.extname(match)) })
            }
          }
        }

        return { hooks }
      }),
    )

    const HOOK_TIMEOUT_MS = 5000
    const CIRCUIT_BREAKER_THRESHOLD = 3
    const hookFailures = new Map<string, number>()

    const trigger = Effect.fn("Plugin.trigger")(function* <
      Name extends TriggerName,
      Input = Parameters<Required<Hooks>[Name]>[0],
      Output = Parameters<Required<Hooks>[Name]>[1],
    >(name: Name, input: Input, output: Output) {
      if (!name) return output
      const s = yield* InstanceState.get(state)
      for (let idx = 0; idx < s.hooks.length; idx++) {
        const hook = s.hooks[idx]
        const fn = hook[name] as ((input: Input, output: Output) => Promise<void>) | undefined
        if (!fn) continue
        const hookID = `plugin#${String(name)}#${idx}`
        if ((hookFailures.get(hookID) ?? 0) >= CIRCUIT_BREAKER_THRESHOLD) {
          yield* Effect.logWarning("hook circuit-breaker open, skipping", { hook: hookID })
          continue
        }
        const snapshot = structuredClone(output)
        const failed = yield* Effect.tryPromise({
          try: async () => {
            await Promise.race([
              Promise.resolve(fn(input, output)),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`hook timed out after ${HOOK_TIMEOUT_MS}ms`)), HOOK_TIMEOUT_MS),
              ),
            ])
          },
          catch: (err) => err,
        }).pipe(
          Effect.map(() => false),
          Effect.catch((err) => {
            //  upstream-parity bridge - v0.1.11 packages/opencode/src/plugin/index.ts:698 keeps Object.assign(output as any, snapshot).
            Object.assign(output as any, snapshot)
            const count = (hookFailures.get(hookID) ?? 0) + 1
            hookFailures.set(hookID, count)
            return Effect.logError("file hook failed, output rolled back", {
              hook: hookID,
              event: String(name),
              error: errorMessage(err),
              consecutiveFailures: count,
              circuitOpen: count >= CIRCUIT_BREAKER_THRESHOLD,
            }).pipe(Effect.as(true))
          }),
        )
        if (!failed) hookFailures.delete(hookID)
      }
      const fh = yield* InstanceState.get(fileHookState)
      for (let idx = 0; idx < fh.hooks.length; idx++) {
        const hook = fh.hooks[idx]
        const fn = hook[name] as ((input: Input, output: Output) => Promise<void>) | undefined
        if (!fn) continue
        const hookID = `file#${String(name)}#${idx}`
        if ((hookFailures.get(hookID) ?? 0) >= CIRCUIT_BREAKER_THRESHOLD) {
          yield* Effect.logWarning("hook circuit-breaker open, skipping", { hook: hookID })
          continue
        }
        const snapshot = structuredClone(output)
        const failed = yield* Effect.tryPromise({
          try: async () => {
            await Promise.race([
              Promise.resolve(fn(input, output)),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`hook timed out after ${HOOK_TIMEOUT_MS}ms`)), HOOK_TIMEOUT_MS),
              ),
            ])
          },
          catch: (err) => err,
        }).pipe(
          Effect.map(() => false),
          Effect.catch((err) => {
            //  upstream-parity bridge - v0.1.11 packages/opencode/src/plugin/index.ts:698 keeps Object.assign(output as any, snapshot).
            Object.assign(output as any, snapshot)
            const count = (hookFailures.get(hookID) ?? 0) + 1
            hookFailures.set(hookID, count)
            return Effect.logError("file hook failed, output rolled back", {
              hook: hookID,
              event: String(name),
              error: errorMessage(err),
              consecutiveFailures: count,
              circuitOpen: count >= CIRCUIT_BREAKER_THRESHOLD,
            }).pipe(Effect.as(true))
          }),
        )
        if (!failed) hookFailures.delete(hookID)
      }
      return output
    })

    const list = Effect.fn("Plugin.list")(function* () {
      const s = yield* InstanceState.get(state)
      return s.hooks
    })

    const init = Effect.fn("Plugin.init")(function* () {
      yield* InstanceState.get(state)
      yield* InstanceState.get(fileHookState)
    })

    const reloadFileHooks: Interface["reloadFileHooks"] = Effect.fn("Plugin.reloadFileHooks")(function* () {
      yield* InstanceState.invalidate(fileHookState)
    })

    return Service.of({ trigger, list, init, reloadFileHooks })
  }),
)

export const defaultLayer = layer

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, PluginV2.node],
})

export * as Plugin from "."
