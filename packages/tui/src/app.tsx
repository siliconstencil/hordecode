import { readNeverAsk, saveNeverAsk } from "./util/never-ask"
import { render, TimeToFirstDraw, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { registerOpencodeSpinner } from "./component/register-spinner"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { Deferred, Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Log } from "@opencode-ai/core/util"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { ClipboardProvider, useClipboard } from "./context/clipboard"
import { ExitProvider, useExit } from "./context/exit"
import { EpilogueProvider } from "./context/epilogue"
import * as Selection from "./util/selection"
import { createCliRenderer, MouseButton, TextAttributes, type KeyEvent, type Renderable } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { stat } from "node:fs/promises"
import { RouteProvider, useRoute } from "./context/route"
import { routeAllowsSessionNotice } from "./context/route-scope"
import { startRoute } from "./context/route-start"
import {
  Switch,
  Match,
  createEffect,
  createMemo,
  ErrorBoundary,
  createSignal,
  onMount,
  onCleanup,
  batch,
  Show,
  on,
} from "solid-js"
import { TuiPathsProvider, TuiStartupProvider, TuiTerminalEnvironmentProvider, useTuiStartup } from "./context/runtime"
import { DialogProvider, useDialog } from "./ui/dialog"
import { DialogProvider as DialogProviderList } from "./component/dialog-provider"
import { ErrorComponent } from "./component/error-component"
import { PluginRouteMissing } from "./component/plugin-route-missing"
import { ProjectProvider, useProject } from "./context/project"
import { EditorContextProvider } from "./context/editor"
import { LocationProvider } from "./context/location"
import { useEvent } from "./context/event"
import { SDKProvider, useSDK } from "./context/sdk"
import { StartupLoading } from "./component/startup-loading"
import { SyncProvider, useSync } from "./context/sync"
import { DataProvider } from "./context/data"
import { LocalProvider, useLocal } from "./context/local"
import { KeybindProvider } from "./context/keybind"
import { PermissionProvider, usePermission, type PermissionMode } from "./context/permission"
import { DialogModel } from "./component/dialog-model"
import { useConnected } from "./component/use-connected"
import { DialogMcp } from "./component/dialog-mcp"
import { DialogDebug } from "./component/dialog-debug"
import { DialogStatus } from "./component/dialog-status"
import { DialogGoUsage } from "./component/dialog-go-usage"
import { showUnknownConfigKeys } from "./component/config-warnings"
import { loadAdvisorState } from "./component/advisor-state"
import { DialogThemeList } from "./component/dialog-theme-list"
import { DialogLanguageList } from "./component/dialog-language-list"
import { DialogHelp } from "./ui/dialog-help"
import { DialogAgent } from "./component/dialog-agent"
import { DialogSessionList } from "./component/dialog-session-list"
import { DialogWorkspaceList } from "./component/dialog-workspace-list"
import { DialogConsoleOrg } from "./component/dialog-console-org"
import { ThemeProvider, useTheme } from "./context/theme"
import { Home } from "./routes/home"
import { Session } from "./routes/session"
import { PromptHistoryProvider } from "./component/prompt/history"
import { FrecencyProvider } from "./component/prompt/frecency"
import { PromptStashProvider } from "./component/prompt/stash"
import { DialogAlert } from "./ui/dialog-alert"
import { DialogConfirm } from "./ui/dialog-confirm"
import { ToastProvider, useToast } from "./ui/toast"
import { isDefaultTitle } from "./util/session"
import { autoReplyPermission } from "./util/permission-auto"
import { latestRootSessionID } from "./util/session-directory"
import { KVProvider, useKV } from "./context/kv"
import { LanguageProvider } from "./context/language"
import * as Model from "./util/model"
import { ArgsProvider, useArgs, type Args } from "./context/args"
import { openUrl } from "@opencode-ai/core/open"
import { PromptRefProvider, usePromptRef } from "./context/prompt"
import { TuiConfigProvider, useTuiConfig, type TuiConfig } from "./config"
import { createTuiApiAdapters } from "./plugin/adapters"
import { createTuiApi } from "./plugin/api"
import { createPluginRuntime, PluginRuntimeProvider, usePluginRuntime, type TuiPluginHost } from "./plugin/runtime"
import { CommandPaletteDialog } from "./component/command-palette"
import {
  COMMAND_PALETTE_COMMAND,
  OPENCODE_BASE_MODE,
  OpencodeKeymapProvider,
  registerOpencodeKeymap,
  useBindings,
  useOpencodeKeymap,
} from "./keymap"

import type { EventSource } from "./context/sdk"
import { DialogVariant } from "./component/dialog-variant"
import { DialogNotices } from "./component/dialog-notices"
import { DialogLoops } from "./component/dialog-loops"
import { DialogApprovals } from "./component/dialog-approvals"
import { DialogWorkflows } from "./component/dialog-workflows"
import { DialogWorktree } from "./component/dialog-worktree"
import { DialogPeer } from "./component/dialog-peer"
import { DialogImageList } from "./component/dialog-image-list"
import { DialogContextLimit } from "./component/dialog-context-limit"
import { DialogModalities } from "./component/dialog-modalities"
import { DialogSwitches } from "./component/dialog-switches"
import { DialogAdvisor } from "./component/dialog-advisor"
import { DialogSelect } from "./ui/dialog-select"
import { CommandProvider } from "./component/dialog-command"
import { createTuiAttention } from "./attention"
import * as TuiAudio from "./audio"
import { win32DisableProcessedInput, win32FlushInputBuffer } from "./terminal-win32"
import { destroyRenderer } from "./util/renderer"
import { logConsoleErrors } from "./util/console-log"
import { cliErrorMessage, errorFormat } from "./util/error"
// Bounded plugin teardown and exit deadline hook (opencode 1.19.6 packages/tui/src/app.tsx:206-219).
import { disposePluginHost } from "./shutdown"
// double-press Ctrl+C and abort-before-exit intent.
import { ExitIntentProvider, createExitIntent, isCtrlCPress } from "./exit-intent"

registerOpencodeSpinner()

const log = Log.create({ service: "tui.app" })

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

const appGlobalBindingCommands = [
  "session.list",
  "session.new",
  "session.quick_switch.1",
  "session.quick_switch.2",
  "session.quick_switch.3",
  "session.quick_switch.4",
  "session.quick_switch.5",
  "session.quick_switch.6",
  "session.quick_switch.7",
  "session.quick_switch.8",
  "session.quick_switch.9",
] as const

const appBindingCommands = [
  "command.palette.show",
  "model.list",
  "model.cycle_recent",
  "model.cycle_recent_reverse",
  "model.cycle_favorite",
  "model.cycle_favorite_reverse",
  "agent.list",
  "mcp.list",
  "agent.cycle",
  "agent.cycle.reverse",
  "variant.cycle",
  "variant.list",
  "provider.connect",
  "console.org.switch",
  "opencode.status",
  "opencode.debug",
  "theme.switch",
  "theme.switch_mode",
  "theme.mode.lock",
  "help.show",
  "docs.open",
  "workspace.list",
  "app.debug",
  "app.console",
  "app.heap_snapshot",
  "terminal.suspend",
  "terminal.title.toggle",
  "app.toggle.animations",
  "app.toggle.file_context",
  "app.toggle.diffwrap",
  "app.toggle.paste_summary",
  "app.toggle.session_directory_filter",
  "permission.mode",
] as const

export type TuiInput = {
  url: string
  args: Args
  config: TuiConfig.Resolved
  onSnapshot?: () => Promise<string[]>
  directory?: string
  fetch?: typeof fetch
  headers?: RequestInit["headers"]
  events?: EventSource
  pluginHost: TuiPluginHost
  // Test and caller overrides for the bounded teardown
  // (opencode 1.19.6 packages/tui/src/app.tsx:150).
  pluginDisposeTimeoutMs?: number
  onExit?: () => void
  // Test and caller renderer factory override (opencode 1.19.6 packages/tui/src/app.tsx:206-219).
  createRenderer?: (options: Parameters<typeof createCliRenderer>[0]) => ReturnType<typeof createCliRenderer>
}

function errorMessage(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "message" in error.data &&
    typeof error.data.message === "string"
  ) {
    return error.data.message
  }
  return error instanceof Error ? error.message : String(error)
}

function isVersionGreater(left: string, right: string) {
  const parse = (value: string) => {
    const [core, prerelease] = value.replace(/^v/, "").split("-", 2)
    return { core: core.split(".").map((part) => Number.parseInt(part, 10) || 0), prerelease }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index++) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (difference) return difference > 0
  }
  if (a.prerelease === b.prerelease) return false
  if (!a.prerelease) return true
  if (!b.prerelease) return false
  return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true }) > 0
}

export const run = Effect.fn("Tui.run")(function* (input: TuiInput) {
  const global = yield* Global.Service
  const exit = { epilogue: undefined as string | undefined, reason: undefined as unknown }
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const renderer = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            (input.createRenderer ?? createCliRenderer)({
              externalOutputMode: "passthrough",
              targetFps: 60,
              gatherStats: false,
              exitOnCtrlC: false,
              useKittyKeyboard: {},
              autoFocus: false,
              openConsoleOnError: false,
              useMouse: !Flag.OPENCODE_DISABLE_MOUSE && input.config.mouse,
              consoleOptions: {
                // FORK_DELTA: the overlay is a developer log (console output and
                // trust warnings), not the agent transcript. Name it so the label
                // does not promise a surface it does not have.
                title: "Developer log",
                keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
              },
            }),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
        (renderer) =>
          Effect.sync(() => {
            destroyRenderer(renderer)
          }),
      )
      win32DisableProcessedInput()
      // Every component that follows the terminal size adds a listener, and a permission question passed the default of
      // 10. Bun then prints its leak warning into the terminal, which scrolls the screen under the renderer.
      renderer.setMaxListeners(100)
      yield* Effect.acquireRelease(
        Effect.sync(() => logConsoleErrors((message, extra) => log.error(message, extra))),
        (restore) => Effect.sync(restore),
      )
      // FORK_DELTA: one startup line is the console empty-state hint. The overlay
      // caches console output while hidden, so this is the first line a user sees
      // when the log has no errors yet. Trust warnings land here too.
      console.info(
        "Developer log: console output and trust warnings appear here; this is not the agent transcript.",
      )
      const keymap = createDefaultOpenTuiKeymap(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => registerOpencodeKeymap(keymap, renderer, input.config)),
        (unregister) => Effect.sync(unregister),
      )
      // Bound plugin host disposal so a hung plugin cannot block exit
      // (opencode 1.19.6 packages/tui/src/app.tsx:205-211 awaits it without a bound).
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => disposePluginHost(input.pluginHost, input.pluginDisposeTimeoutMs)),
      )
      yield* Effect.addFinalizer(() => Effect.sync(TuiAudio.dispose))
      const shutdown = yield* Deferred.make<unknown>()
      const onSighup = () => destroyRenderer(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => process.on("SIGHUP", onSighup)),
        () => Effect.sync(() => process.off("SIGHUP", onSighup)),
      )
      renderer.once("destroy", () => {
        // Start the overall exit deadline when the renderer closes
        // (opencode 1.19.6 packages/tui/src/app.tsx:219 only resolves shutdown).
        input.onExit?.()
        Deferred.doneUnsafe(shutdown, Effect.void)
      })
      const pluginRuntime = createPluginRuntime()

      yield* Effect.tryPromise(async () => {
        // Prewarm palette before ThemeProvider mounts so `system` theme avoids a first-paint fallback flash.
        void renderer.getPalette({ size: 16 }).catch(() => undefined)
        const mode = (await renderer.waitForThemeMode(1000)) ?? "dark"
        if (renderer.isDestroyed) return

        await render(() => {
          return (
            <ExitProvider
              exit={(reason) => {
                if (renderer.isDestroyed) return
                exit.reason = reason
                destroyRenderer(renderer)
              }}
            >
              <EpilogueProvider set={(value) => (exit.epilogue = value)}>
                <ErrorBoundary fallback={(error, reset) => <ErrorComponent error={error} reset={reset} mode={mode} />}>
                  <TuiPathsProvider
                    value={{
                      cwd: process.cwd(),
                      home: global.home,
                      state: global.state,
                      worktree: global.data + "/worktree",
                    }}
                  >
                    <TuiTerminalEnvironmentProvider
                      value={{
                        platform: process.platform,
                        multiplexer: process.env.TMUX ? "tmux" : process.env.STY ? "screen" : undefined,
                        displayServer: process.env.WAYLAND_DISPLAY
                          ? "wayland"
                          : process.env.DISPLAY
                            ? "x11"
                            : undefined,
                      }}
                    >
                      <TuiStartupProvider
                        value={{
                          initialRoute: startRoute(),
                          skipInitialLoading: Boolean(process.env.HORDECODE_FAST_BOOT ?? process.env.OPENCODE_FAST_BOOT),
                        }}
                      >
                        <ClipboardProvider>
                          <OpencodeKeymapProvider keymap={keymap}>
                            <ArgsProvider {...input.args}>
                              <KVProvider>
                                <LanguageProvider>
                                <ToastProvider>
                                  <RouteProvider
                                    initialRoute={
                                      input.args.continue
                                        ? {
                                            type: "session",
                                            sessionID: "dummy",
                                          }
                                        : undefined
                                    }
                                  >
                                    <TuiConfigProvider config={input.config}>
                                      <PluginRuntimeProvider value={pluginRuntime}>
                                        <SDKProvider
                                          url={input.url}
                                          directory={input.directory}
                                          fetch={input.fetch}
                                          headers={input.headers}
                                          events={input.events}
                                        >
                                          <ProjectProvider>
                                            <SyncProvider>
                                              <DataProvider>
                                                <ThemeProvider mode={mode}>
                                                  <LocalProvider>
                                                    <KeybindProvider>
                                                    <PermissionProvider>
                                                      <PromptStashProvider>
                                                      <DialogProvider>
                                                        <CommandProvider>
                                                        <FrecencyProvider>
                                                          <PromptHistoryProvider>
                                                            <PromptRefProvider>
                                                              <EditorContextProvider>
                                                                <LocationProvider>
                                                                  <App
                                                                    onSnapshot={input.onSnapshot}
                                                                    pluginHost={input.pluginHost}
                                                                  />
                                                                </LocationProvider>
                                                              </EditorContextProvider>
                                                            </PromptRefProvider>
                                                          </PromptHistoryProvider>
                                                        </FrecencyProvider>
                                                      </CommandProvider>
                                                      </DialogProvider>
                                                    </PromptStashProvider>
                                                    </PermissionProvider>
                                                    </KeybindProvider>
                                                  </LocalProvider>
                                                </ThemeProvider>
                                              </DataProvider>
                                            </SyncProvider>
                                          </ProjectProvider>
                                        </SDKProvider>
                                      </PluginRuntimeProvider>
                                    </TuiConfigProvider>
                                  </RouteProvider>
                                </ToastProvider>
                                </LanguageProvider>
                              </KVProvider>
                            </ArgsProvider>
                          </OpencodeKeymapProvider>
                        </ClipboardProvider>
                      </TuiStartupProvider>
                    </TuiTerminalEnvironmentProvider>
                  </TuiPathsProvider>
                </ErrorBoundary>
              </EpilogueProvider>
            </ExitProvider>
          )
        }, renderer)
      })
      yield* Deferred.await(shutdown)
      return { epilogue: exit.epilogue, reason: exit.reason }
    }),
  )
  yield* Effect.sync(() => {
    win32FlushInputBuffer()
    if (result.reason !== undefined) {
      process.stderr.write((cliErrorMessage(result.reason) ?? errorFormat(result.reason)) + "\n")
      process.exitCode = 1
    }
    if (result.epilogue) process.stdout.write(result.epilogue + "\n")
  })
})

function App(props: { onSnapshot?: () => Promise<string[]>; pluginHost: TuiPluginHost }) {
  const startup = useTuiStartup()
  const tuiConfig = useTuiConfig()
  const route = useRoute()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const dialog = useDialog()
  const local = useLocal()
  const kv = useKV()
  const keymap = useOpencodeKeymap()
  const event = useEvent()
  const sdk = useSDK()
  const toast = useToast()
  const themeState = useTheme()
  const { theme, mode, setMode, locked, lock, unlock } = themeState
  const sync = useSync()
  const project = useProject()
  const exit = useExit()
  const promptRef = usePromptRef()
  const pluginRuntime = usePluginRuntime()
  const attention = createTuiAttention({ renderer, config: tuiConfig, kv })
  const clipboard = useClipboard()
  const permission = usePermission()
  // Shared Ctrl+C and /exit intent for busy and idle turns.
  const exitIntent = createExitIntent({
    exit: () => exit(),
    status: () => {
      const data = route.data
      if (data.type !== "session") return undefined
      return sync.data.session_status?.[data.sessionID]
    },
    abort: () => {
      const data = route.data
      if (data.type !== "session") return undefined
      return sdk.client.session.abort({ sessionID: data.sessionID }).then(
        () => undefined,
        () => undefined,
      )
    },
  })
  onCleanup(() => exitIntent.dispose())

  // Hydrate never-ask from server on startup (durable via Storage).
  // When workspace is undefined (plain non-project session) we omit the
  // query param so WorkspaceRoutingMiddleware falls back to directory=cwd
  // rather than sending workspace="" which previously triggered the
  // "Failed to persist never-ask" path on some validation branches.
  onMount(() => {
    void (async () => {
      try {
        const workspace = project.workspace.current() ?? undefined
        const value = await readNeverAsk(sdk.client, { workspace, directory: sdk.directory })
        if (value !== undefined) local.neverAsk.set(value)
      } catch {}
    })()
  })

  // permission.mode "auto" answers the asks this TUI sees. A background subagent never publishes
  // an ask (its asks are decided server-side), so mirror the mode to the instance-wide skip-all
  // switch (MiMo Code 0.1.11 tui context/local.tsx:470-490, permission.setSkipAll).
  const persistSkipAll = async (enabled: boolean) => {
    try {
      const result = await sdk.client.permission.setSkipAll({
        enabled,
        workspace: project.workspace.current() || undefined,
        directory: sdk.directory,
      })
      if (result.error) throw result.error
    } catch {
      toast.show({ variant: "error", message: "Failed to persist auto-approve for background agents", duration: 4000 })
    }
  }
  // permission.mode "careful" (guardrail profile) is mirrored to the instance-wide careful switch the
  // same way; the server clears skip-all when careful is enabled and the reverse, so the two never overlap.
  const persistCareful = async (enabled: boolean) => {
    try {
      const result = await sdk.client.permission.setCareful({
        enabled,
        workspace: project.workspace.current() || undefined,
        directory: sdk.directory,
      })
      if (result.error) throw result.error
    } catch {
      toast.show({ variant: "error", message: "Failed to persist careful mode for background agents", duration: 4000 })
    }
  }
  // Applies a profile chosen from the guardrail dialog and mirrors the change to the server.
  const applyProfile = (mode: PermissionMode) => {
    const previous = permission.mode
    permission.set(mode)
    if (mode === "auto") void persistSkipAll(true)
    else if (mode === "careful") void persistCareful(true)
    else if (previous === "auto") void persistSkipAll(false)
    else if (previous === "careful") void persistCareful(false)
  }
  onMount(() => {
    if (permission.mode === "auto") void persistSkipAll(true)
    if (permission.mode === "careful") void persistCareful(true)
  })
  // The switches live in the server's instance. A rebuilt instance (config change, /reload) starts without them, so
  // careful was silently off for background agents after the first config write.
  let reloading = false
  event.on("server.instance.disposed", (_evt, { directory }) => {
    if (sdk.directory && directory && directory !== sdk.directory) return
    if (permission.mode === "auto") void persistSkipAll(true)
    if (permission.mode === "careful") void persistCareful(true)
    if (local.neverAsk.current())
      void sdk.client.question
        .setNeverAsk({
          enabled: true,
          workspace: project.workspace.current() || undefined,
          directory: sdk.directory,
        })
        .catch(() => {})
    if (!reloading) return
    reloading = false
    toast.show({
      variant: "info",
      message: "Reloaded: settings, tools and MCP servers are fresh. \"Allow always\" choices are cleared.",
      duration: 5000,
    })
  })
  // The stored per-project profile is read after startup; mirror it to background agents and say so.
  // Hordecode: only careful is restored; auto-approve is session-only (opencode 1.19.5
  // tui context/permission.tsx:12-20 starts auto only from the launch flag).
  createEffect(() => {
    if (permission.restored !== "careful") return
    void persistCareful(true)
    toast.show({ variant: "warning", message: "Careful mode restored for this project", duration: 3000 })
  })

  // Auto-approve non-forced permission requests when permission.mode === "auto". A forced ask
  // always needs a human; the server marks it on the request, not in a client-side name list.
  event.on("permission.asked", (evt) => {
    autoReplyPermission({
      mode: permission.mode,
      permission: evt.properties,
      reply: (reply) =>
        void sdk.client.permission
          .reply({
            requestID: evt.properties.id,
            reply,
            automatic: true,
            workspace: project.workspace.current(),
          })
          .catch(() => {}),
    })
  })
  createEffect(() => {
    const all = Object.values(sync.data.permission).flat()
    if (all.length === 0) return
    for (const req of all) {
      autoReplyPermission({
        mode: permission.mode,
        permission: req,
        reply: (reply) =>
          void sdk.client.permission
            .reply({
              requestID: req.id,
              reply,
              automatic: true,
              workspace: project.workspace.current(),
            })
            .catch(() => {}),
      })
    }
  })

  const api = createTuiApi(
    createTuiApiAdapters({
      version: InstallationVersion,
      tuiConfig,
      dialog,
      keymap,
      kv,
      route,
      routes: pluginRuntime.routes,
      event,
      sdk,
      sync,
      theme: themeState,
      toast,
      renderer,
      attention,
      Slot: pluginRuntime.Slot,
    }),
  )
  const [ready, setReady] = createSignal(false)
  props.pluginHost
    .start({
      api,
      config: tuiConfig,
      runtime: pluginRuntime,
      dispose: () => attention.dispose(),
    })
    .catch((error) => {
      console.error("Failed to load TUI plugins", error)
    })
    .finally(() => {
      setReady(true)
    })

  // Let selection copy/dismiss win ahead of normal bindings when explicit copy is required.
  const offSelectionKeys = keymap.intercept(
    "key",
    ({ event }) => {
      if (!Flag.HORDECODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
      Selection.handleSelectionKey(renderer, toast, event, clipboard)
    },
    { priority: 1 },
  )
  createEffect(() => {
    if (sync.status !== "error") return
    const off = keymap.intercept(
      "key",
      ({ event }) => {
        if (event.name !== "r" || event.ctrl || event.meta) return
        void sync.bootstrap().catch(() => {})
        event.preventDefault?.()
        event.stopPropagation?.()
      },
      { priority: 100 },
    )
    onCleanup(off)
  })

  onCleanup(() => {
    offSelectionKeys()
    attention.dispose()
  })

  // Wire up console copy-to-clipboard via opentui's onCopySelection callback
  renderer.console.onCopySelection = async (text: string) => {
    if (!text || text.length === 0) return

    await clipboard
      .write?.(text)
      .then(() => toast.show({ message: "Copied to clipboard", variant: "info" }))
      .catch(toast.error)

    renderer.clearSelection()
  }
  const [terminalTitleEnabled, setTerminalTitleEnabled] = createSignal(kv.get("terminal_title_enabled", true))
  const [pasteSummaryEnabled, setPasteSummaryEnabled] = createSignal(
    kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary),
  )

  // Update terminal window title based on current route and session
  createEffect(() => {
    if (!terminalTitleEnabled() || Flag.OPENCODE_DISABLE_TERMINAL_TITLE) return

    if (route.data.type === "home") {
      renderer.setTerminalTitle("Hordecode")
      return
    }

    if (route.data.type === "session") {
      const session = sync.session.get(route.data.sessionID)
      if (!session || isDefaultTitle(session.title)) {
        renderer.setTerminalTitle("Hordecode")
        return
      }

      const title = session.title.length > 40 ? session.title.slice(0, 37) + "…" : session.title
      renderer.setTerminalTitle(`HC | ${title}`)
      return
    }

    if (route.data.type === "plugin") {
      renderer.setTerminalTitle(`HC | ${route.data.id}`)
    }
  })

  const args = useArgs()
  onMount(() => {
    batch(() => {
      if (args.agent) local.agent.set(args.agent)
      if (args.model) {
        const { providerID, modelID } = Model.parse(args.model)
        if (!providerID || !modelID)
          return toast.show({
            variant: "warning",
            message: `Invalid model format: ${args.model}`,
            duration: 3000,
          })
        local.model.set({ providerID, modelID }, { recent: true })
      }
      if (args.sessionID && !args.fork) {
        route.navigate({
          type: "session",
          sessionID: args.sessionID,
        })
      }
    })
  })

  let continued = false
  createEffect(() => {
    // When using -c, session list is loaded in blocking phase, so we can navigate at "partial"
    if (continued || sync.status === "loading" || !args.continue) return
    const match = latestRootSessionID(sync.data.session)
    if (match) {
      continued = true
      if (args.fork) {
        void sdk.client.session.fork({ sessionID: match }).then((result) => {
          if (result.data?.id) {
            route.navigate({ type: "session", sessionID: result.data.id })
          } else {
            toast.show({ message: "Failed to fork session", variant: "error" })
          }
        })
      } else {
        route.navigate({ type: "session", sessionID: match })
      }
    }
  })

  // Hordecode: unknown config keys are announced once after bootstrap, same one-shot pattern as the
  // --fork effect below (upstream app.tsx:517).
  let configWarningsShown = false
  createEffect(() => {
    if (configWarningsShown || sync.status !== "complete") return
    configWarningsShown = true
    for (const message of tuiConfig.problems ?? []) toast.show({ variant: "warning", message, duration: 8000 })
    void showUnknownConfigKeys(sdk, toast)
    void loadAdvisorState(sdk.client)
  })

  // Handle --session with --fork: wait for sync to be fully complete before forking
  // (session list loads in non-blocking phase for --session, so we must wait for "complete"
  // to avoid a race where reconcile overwrites the newly forked session)
  let forked = false
  createEffect(() => {
    if (forked || sync.status !== "complete" || !args.sessionID || !args.fork) return
    forked = true
    void sdk.client.session.fork({ sessionID: args.sessionID }).then((result) => {
      if (result.data?.id) {
        route.navigate({ type: "session", sessionID: result.data.id })
      } else {
        toast.show({ message: "Failed to fork session", variant: "error" })
      }
    })
  })

  createEffect(
    on(
      () => sync.status === "complete" && sync.data.provider.length === 0,
      (isEmpty, wasEmpty) => {
        // only trigger when we transition into an empty-provider state
        if (!isEmpty || wasEmpty) return
        dialog.replace(() => <DialogProviderList />)
      },
    ),
  )

  const connected = useConnected()
  const currentWorktreeWorkspace = createMemo(() => {
    const workspaceID = project.workspace.current()
    if (!workspaceID) return
    const workspace = project.workspace.get(workspaceID)
    if (workspace?.type !== "worktree" || !workspace.directory) return
    return workspace
  })
  const appCommands = createMemo(() =>
    [
      {
        name: COMMAND_PALETTE_COMMAND,
        title: "Settings and commands",
        category: "System",
        hidden: true,
        // The hint under the prompt calls this window "settings", so that word opens it too.
        slashName: "settings",
        slashAliases: ["config"],
        run: () => {
          dialog.replace(() => <CommandPaletteDialog />)
        },
      },
      {
        name: "session.list",
        title: "Switch session",
        category: "Session",
        suggested: sync.data.session.length > 0,
        slashName: "sessions",
        slashAliases: ["resume", "continue"],
        run: () => {
          dialog.replace(() => <DialogSessionList />)
        },
      },
      {
        name: "session.new",
        title: "New session",
        suggested: route.data.type === "session",
        category: "Session",
        slashName: "new",
        slashAliases: ["clear"],
        run: () => {
          route.navigate({
            type: "home",
          })
          dialog.clear()
        },
      },
      {
        name: "workflow.list",
        title: "Workflows",
        category: "Session",
        slashName: "workflows",
        run: () => {
          dialog.replace(() => <DialogWorkflows />)
        },
      },
      {
        name: "permission.approvals",
        title: "Allowed until restart (withdraw)",
        category: "System",
        slashName: "approvals",
        run: () => {
          dialog.replace(() => <DialogApprovals />)
        },
      },
      {
        name: "app.reload",
        title: "Reload settings, tools and MCP servers",
        category: "System",
        slashName: "reload",
        run: async () => {
          dialog.clear()
          reloading = true
          const result = await sdk.client.global.reload().catch(() => undefined)
          if (!result?.data) {
            reloading = false
            toast.show({ variant: "error", message: "Reload failed. Nothing changed.", duration: 5000 })
            return
          }
          // No count: it includes background writers the user never sees.
          if (result.data.running > 0)
            toast.show({ variant: "info", message: "Reload starts when the running work is done.", duration: 5000 })
        },
      },
      {
        name: "notice.list",
        title: "Notices",
        category: "System",
        slashName: "notices",
        run: () => {
          dialog.replace(() => <DialogNotices />)
        },
      },
      {
        name: "cron.list",
        title: "Scheduled jobs and loops",
        category: "Session",
        // Hordecode: an exact `/loops` lists jobs locally without a model turn (local slash commands win on an exact
        // match, autocomplete.tsx select); `/loops cancel <id>` and other arguments still reach the server command.
        slashName: "loops",
        // The server lists the command only while the cron switch is on.
        enabled: () => sync.data.command.some((item) => item.name === "loops"),
        run: () => {
          dialog.replace(() => <DialogLoops />)
        },
      },
      {
        name: "workspace.copy_path",
        title: "Copy worktree path",
        category: "Workspace",
        enabled: () => currentWorktreeWorkspace() !== undefined,
        run: async () => {
          const workspace = currentWorktreeWorkspace()
          if (!workspace?.directory) return
          await clipboard
            .write?.(workspace.directory)
            .then(() => toast.show({ message: "Copied worktree path", variant: "info" }))
            .catch(toast.error)
          dialog.clear()
        },
      },
      {
        name: "workspace.list",
        title: "Manage workspaces",
        category: "Workspace",
        hidden: !Flag.HORDECODE_EXPERIMENTAL_WORKSPACES,
        slashName: "workspaces",
        run: () => {
          dialog.replace(() => <DialogWorkspaceList />)
        },
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        name: `session.quick_switch.${i + 1}`,
        title: `Switch to session in quick slot ${i + 1}`,
        category: "Session",
        hidden: true,
        run: () => {
          local.session.quickSwitch(i + 1)
        },
      })),
      {
        name: "model.list",
        title: "Switch model",
        suggested: true,
        category: "Agent",
        slashName: "models",
        // Bias /mo toward /models over /move without changing global fuzzy scoring.
        slashAliases: ["mo"],
        run: () => {
          dialog.replace(() => <DialogModel />)
        },
      },
      {
        name: "model.cycle_recent",
        title: "Model cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycle(1)
        },
      },
      {
        name: "model.cycle_recent_reverse",
        title: "Model cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycle(-1)
        },
      },
      {
        name: "model.cycle_favorite",
        title: "Favorite cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(1)
        },
      },
      {
        name: "model.cycle_favorite_reverse",
        title: "Favorite cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(-1)
        },
      },
      {
        name: "agent.list",
        title: "Switch agent",
        category: "Agent",
        slashName: "agents",
        run: () => {
          dialog.replace(() => <DialogAgent />)
        },
      },
      {
        name: "mcp.list",
        title: "Toggle MCPs",
        category: "Agent",
        slashName: "mcps",
        run: () => {
          dialog.replace(() => <DialogMcp />)
        },
      },
      {
        name: "agent.cycle",
        title: "Agent cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          local.agent.move(1)
        },
      },
      {
        name: "variant.cycle",
        title: "Variant cycle",
        category: "Agent",
        hidden: local.model.variant.list().length === 0,
        run: () => {
          local.model.variant.cycle()
        },
      },
      {
        name: "variant.list",
        title: "Switch model variant",
        category: "Agent",
        hidden: local.model.variant.list().length === 0,
        slashName: "variants",
        run: () => {
          if (local.model.variant.list().length === 0) {
            return toast.show({
              title: "No variants available",
              message: "The current model does not support any variants.",
              variant: "info",
            })
          }
          dialog.replace(() => <DialogVariant />)
        },
      },
      {
        name: "agent.cycle.reverse",
        title: "Agent cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          local.agent.move(-1)
        },
      },
      {
        name: "question.never_ask.toggle",
        title: local.neverAsk.current() ? "Disable never-ask" : "Enable never-ask",
        category: "Agent",
        slashName: "never-ask",
        run: async () => {
          const next = !local.neverAsk.current()
          local.neverAsk.set(next)
          toast.show({
            variant: next ? "warning" : "info",
            message: next
              ? "Never-ask ON — I won't prompt you; I'll pick the best option myself until you turn it off (/never-ask). Permission requests still need your approval."
              : "Never-ask OFF — I'll ask you at decision points again.",
            duration: 4000,
          })
          dialog.clear()
          try {
            const workspace = project.workspace.current()
            await saveNeverAsk(sdk.client, { enabled: next, workspace: workspace || undefined, directory: sdk.directory })
          } catch {
            local.neverAsk.set(!next)
            toast.show({ variant: "error", message: "Failed to persist never-ask", duration: 4000 })
          }
        },
      },
      {
        name: "provider.connect",
        title: "Connect provider",
        suggested: !connected(),
        slashName: "connect",
        run: () => {
          dialog.replace(() => <DialogProviderList />)
        },
        category: "Provider",
      },
      ...(sync.data.console_state.switchableOrgCount > 1
        ? [
            {
              name: "console.org.switch",
              title: "Switch org",
              suggested: Boolean(sync.data.console_state.activeOrgName),
              slashName: "org",
              slashAliases: ["orgs", "switch-org"],
              run: () => {
                dialog.replace(() => <DialogConsoleOrg />)
              },
              category: "Provider",
            },
          ]
        : []),
      {
        name: "go.usage",
        title: "Go usage",
        slashName: "usage",
        run: () => {
          dialog.replace(() => <DialogGoUsage />)
        },
        category: "Provider",
      },
      {
        name: "opencode.status",
        title: "View status",
        slashName: "status",
        run: () => {
          dialog.replace(() => <DialogStatus />)
        },
        category: "System",
      },
      {
        name: "opencode.debug",
        title: "View debug info",
        slashName: "debug",
        run: () => {
          dialog.replace(() => <DialogDebug />)
        },
        category: "System",
      },
      {
        name: "peer.list",
        title: "Peers",
        slashName: "peers",
        run: () => {
          dialog.replace(() => <DialogPeer />)
        },
        category: "System",
      },
      {
        name: "worktree.list",
        title: "Worktrees",
        slashName: "worktree",
        slashAliases: ["wt"],
        run: () => {
          dialog.replace(() => <DialogWorktree />)
        },
        category: "System",
      },
      {
        name: "theme.switch",
        title: "Switch theme",
        slashName: "themes",
        run: () => {
          dialog.replace(() => <DialogThemeList />)
        },
        category: "System",
      },
      {
        name: "background.switch",
        title: "Switch background image",
        slashName: "background",
        run: () => {
          dialog.replace(() => <DialogImageList />)
        },
        category: "System",
      },
      {
        name: "context.limit",
        title: "Set context limit",
        slashName: "context-limit",
        run: () => {
          DialogContextLimit.show(dialog)
        },
        category: "System",
      },
      {
        name: "model.modalities",
        title: "Configure input modalities",
        slashName: "modalities",
        run: () => {
          DialogModalities.show(dialog)
        },
        category: "System",
      },
      {
        name: "hordecode.switches",
        title: "Hordecode features",
        run: () => {
          DialogSwitches.show(dialog)
        },
        category: "System",
      },
      {
        name: "theme.switch_mode",
        title: mode() === "dark" ? "Switch to light mode" : "Switch to dark mode",
        slashName: mode() === "dark" ? "light" : "dark",
        run: () => {
          setMode(mode() === "dark" ? "light" : "dark")
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "theme.mode.lock",
        title: locked() ? "Unlock theme mode" : "Lock theme mode",
        run: () => {
          if (locked()) unlock()
          else lock()
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "help.show",
        title: "Help",
        slashName: "help",
        run: () => {
          dialog.replace(() => <DialogHelp />)
        },
        category: "System",
      },
      {
        name: "docs.open",
        title: "Open docs",
        slashName: "doc",
        slashAliases: ["docs"],
        run: () => {
          openUrl("https://hordecode.com/docs/").catch(() => {})
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "language.switch",
        title: "Switch language",
        slashName: "language",
        slashAliases: ["lang"],
        category: "System",
        run: () => {
          dialog.replace(() => <DialogLanguageList />)
        },
      },
      {
        name: "app.exit",
        title: "Exit the app (quit)",
        slashName: "exit",
        slashAliases: ["quit", "q"],
        run: (ctx: CommandContext<Renderable, KeyEvent>) => {
          if (isCtrlCPress(ctx.event)) exitIntent.ctrlC()
          else exitIntent.exitCommand()
        },
        category: "System",
      },
      {
        name: "app.debug",
        title: "Toggle debug panel",
        category: "System",
        run: () => {
          renderer.toggleDebugOverlay()
          // FORK_DELTA: opentui fills the memory line 3s after the overlay opens.
          // It marks takeMemorySnapshot private, but it is the only first-sample
          // hook; without it a freshly opened overlay shows a blank memory line.
          ;(renderer as unknown as { takeMemorySnapshot?: () => void }).takeMemorySnapshot?.()
          dialog.clear()
        },
      },
      {
        name: "app.console",
        title: "Toggle developer log",
        category: "System",
        run: () => {
          renderer.console.toggle()
          dialog.clear()
        },
      },
      {
        name: "app.heap_snapshot",
        title: "Write heap snapshot",
        category: "System",
        run: async () => {
          const files = await props.onSnapshot?.().catch((error) => {
            toast.show({
              variant: "error",
              message: `Heap snapshot failed: ${error instanceof Error ? error.message : String(error)}`,
            })
            return undefined
          })
          if (files) {
            const shown = await Promise.all(
              files.map(async (file) => {
                const info = await stat(file).catch(() => undefined)
                return info ? `${file} (${formatBytes(info.size)})` : file
              }),
            )
            toast.show({
              variant: "info",
              message: `Heap snapshot written to ${shown.join(", ")}`,
              duration: 8000,
            })
          }
          dialog.clear()
        },
      },
      {
        name: "terminal.suspend",
        title: "Suspend terminal",
        category: "System",
        hidden: true,
        enabled: process.platform !== "win32",
        run: () => {
          renderer.suspend()
          process.once("SIGCONT", () => renderer.resume())
          process.kill(0, "SIGTSTP")
        },
      },
      {
        name: "terminal.title.toggle",
        title: terminalTitleEnabled() ? "Disable terminal title" : "Enable terminal title",
        category: "System",
        run: () => {
          setTerminalTitleEnabled((prev) => {
            const next = !prev
            kv.set("terminal_title_enabled", next)
            if (!next) renderer.setTerminalTitle("")
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.animations",
        title: kv.get("animations_enabled", true) ? "Disable animations" : "Enable animations",
        category: "System",
        run: () => {
          kv.set("animations_enabled", !kv.get("animations_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.file_context",
        title: kv.get("file_context_enabled", true) ? "Disable file context" : "Enable file context",
        category: "System",
        run: () => {
          kv.set("file_context_enabled", !kv.get("file_context_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.diffwrap",
        title: kv.get("diff_wrap_mode", "word") === "word" ? "Disable diff wrapping" : "Enable diff wrapping",
        category: "System",
        run: () => {
          const current = kv.get("diff_wrap_mode", "word")
          kv.set("diff_wrap_mode", current === "word" ? "none" : "word")
          dialog.clear()
        },
      },
      {
        name: "app.toggle.paste_summary",
        title: pasteSummaryEnabled() ? "Disable paste summary" : "Enable paste summary",
        category: "System",
        run: () => {
          setPasteSummaryEnabled((prev) => {
            const next = !prev
            kv.set("paste_summary_enabled", next)
            return next
          })
          dialog.clear()
        },
      },
      {
        // permission.mode = auto-approve tool permissions; never_ask = auto-decide questions, permissions excluded
        name: "permission.mode",
        title: permission.mode === "auto" ? "Disable auto-approve permissions" : "Enable auto-approve permissions",
        category: "Agent",
        run: () => {
          permission.toggle()
          const enabled = permission.mode === "auto"
          void persistSkipAll(enabled)
          toast.show({
            variant: enabled ? "warning" : "info",
            message: enabled
              ? "Auto-approve enabled, background agents included (deny rules and bash_delete still apply)"
              : "Auto-approve disabled",
            duration: 3000,
          })
          dialog.clear()
        },
      },
      {
        name: "advisor.configure",
        title: "Advisor",
        slashName: "advisor",
        category: "Agent",
        run: () => {
          DialogAdvisor.show(dialog)
        },
      },
      {
        name: "permission.profile",
        title: "Guardrail profile",
        category: "Agent",
        run: () => {
          dialog.replace(() => (
            <DialogSelect<PermissionMode>
              title="Guardrail profile"
              flat={true}
              current={permission.mode}
              options={[
                {
                  value: "careful",
                  title: "Careful - ask before edits, shell commands and web fetches",
                  onSelect: () => {
                    dialog.clear()
                    applyProfile("careful")
                  },
                },
                {
                  value: "normal",
                  title: "Normal - follow your permission rules",
                  onSelect: () => {
                    dialog.clear()
                    applyProfile("normal")
                  },
                },
                {
                  value: "auto",
                  title: "Auto - approve permission requests (deny rules still apply)",
                  onSelect: () => {
                    dialog.clear()
                    applyProfile("auto")
                  },
                },
              ]}
            />
          ))
        },
      },
    ].map((command) => ({
      namespace: "palette",
      ...command,
    })),
  )

  useBindings(() => ({
    commands: appCommands(),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("app", appBindingCommands),
  }))

  useBindings(() => ({
    bindings: tuiConfig.keybinds.gather("app.global", appGlobalBindingCommands),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: () => {
      const current = promptRef.current
      if (!current?.focused) return true
      return current.current.input === ""
    },
    bindings: tuiConfig.keybinds.gather("app_exit", ["app.exit"]),
  }))

  event.on("tui.command.execute", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    keymap.dispatchCommand(evt.properties.command)
  })

  // Scoped toast routing by sessionID (opencode 1.19.6 packages/tui/src/app.tsx:989-997).
  event.on("tui.toast.show", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    const sessionID = (evt.properties as { sessionID?: string }).sessionID
    if (!routeAllowsSessionNotice(route.data, sessionID)) return
    toast.show({
      title: evt.properties.title,
      message: evt.properties.message,
      variant: evt.properties.variant,
      duration: evt.properties.duration,
      details: (evt.properties as { details?: string[] }).details,
    })
  })

  event.on("tui.instructions.loaded", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    const files = evt.properties.files
    if (files.length === 0) return
    toast.show({
      title: "Instructions loaded",
      message: files.join(", "),
      variant: "info",
      duration: 5000,
    })
  })

  event.on("tui.session.select", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    route.navigate({
      type: "session",
      sessionID: evt.properties.sessionID,
    })
  })

  event.on("session.deleted", (evt) => {
    if (route.data.type === "session" && route.data.sessionID === evt.properties.info.id) {
      route.navigate({ type: "home" })
      toast.show({
        variant: "info",
        message: "The current session was deleted",
      })
    }
  })

  event.on("session.error", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    const error = evt.properties.error
    if (error && typeof error === "object" && error.name === "MessageAbortedError") return
    const message = errorMessage(error)

    toast.show({
      variant: "error",
      message,
      duration: 5000,
    })
  })

  event.on("installation.update-available", async (evt) => {
    log.info("installation.update-available", { version: evt.properties.version })
    const version = evt.properties.version

    const skipped = kv.get("skipped_version")
    if (skipped && !isVersionGreater(version, skipped)) return

    const choice = await DialogConfirm.show(
      dialog,
      `Update Available`,
      `A new release v${version} is available. Would you like to update now?`,
      "skip",
    )

    if (choice === false) {
      kv.set("skipped_version", version)
      return
    }

    if (choice !== true) return

    toast.show({
      variant: "info",
      message: `Updating to v${version}…`,
      duration: 30000,
    })

    const result = await sdk.client.global.upgrade({ target: version })

    if (result.error || !result.data?.success) {
      toast.show({
        variant: "error",
        title: "Update Failed",
        message: "Update failed",
        duration: 10000,
      })
      return
    }

    await DialogAlert.show(
      dialog,
      "Update Complete",
       `Successfully updated to Hordecode v${result.data.version}. Please restart the application.`,
    )

    exitIntent.exitCommand()
  })

  const plugin = createMemo(() => {
    if (!ready()) return
    if (route.data.type !== "plugin") return
    const render = pluginRuntime.routes.get(route.data.id)
    if (!render) return <PluginRouteMissing id={route.data.id} onHome={() => route.navigate({ type: "home" })} />
    return render({ params: route.data.data })
  })

  return (
    <ExitIntentProvider value={exitIntent}>
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background}
      onMouseDown={(evt) => {
        if (!Flag.HORDECODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
        if (evt.button !== MouseButton.RIGHT) return

        if (!Selection.copy(renderer, toast, clipboard)) return
        evt.preventDefault()
        evt.stopPropagation()
      }}
      onMouseUp={
        !Flag.HORDECODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT
          ? () => Selection.copy(renderer, toast, clipboard)
          : undefined
      }
    >
      <Show when={Flag.OPENCODE_SHOW_TTFD}>
        <TimeToFirstDraw />
      </Show>
      <Show when={ready()}>
        <box flexGrow={1} minHeight={0} flexDirection="column">
          <Switch>
            <Match when={route.data.type === "home"}>
              <Home />
            </Match>
            <Match when={route.data.type === "session"}>
              <Show when={route.data.type === "session" ? route.data.sessionID : undefined} keyed>
                {(_) => <Session />}
              </Show>
            </Match>
          </Switch>
          {plugin()}
        </box>
        <box flexShrink={0}>
          <pluginRuntime.Slot name="app_bottom" />
        </box>
        <pluginRuntime.Slot name="app" />
      </Show>
      <Show when={sync.status === "error"}>
        <box
          position="absolute"
          left={0}
          right={0}
          top={0}
          bottom={0}
          justifyContent="center"
          alignItems="center"
          backgroundColor={theme.background}
        >
          <box flexDirection="column" gap={1} alignItems="center" padding={2} backgroundColor={theme.backgroundPanel}>
            <text fg={theme.error} attributes={TextAttributes.BOLD}>
              Bootstrap failed
            </text>
            <text fg={theme.textMuted} wrapMode="word" maxWidth={60}>
              {sync.data.bootstrapError ?? "Unknown error"}
            </text>
            <text fg={theme.textMuted}>Press r to retry</text>
          </box>
        </box>
      </Show>
      <Show when={!startup.skipInitialLoading}>
        <StartupLoading ready={ready} />
      </Show>
    </box>
    </ExitIntentProvider>
  )
}
