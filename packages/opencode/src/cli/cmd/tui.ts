import { cmd } from "@/cli/cmd/cmd"
import { Rpc } from "@/util/rpc"
import { type rpc } from "../tui/worker"
import path from "path"
import { fileURLToPath } from "url"
import { UI } from "@/cli/ui"
import { errorMessage } from "@opencode-ai/tui/util/error"
import { withTimeout } from "@/util/timeout"
// Worker shutdown and overall exit bounds (opencode 2.2.5 packages/cli/src/shutdown-deadline.ts).
import { TUI_WORKER_SHUTDOWN_TIMEOUT_MS } from "../checkpoint-drain"
import { armShutdownDeadline } from "../run-shutdown"
import { withNetworkOptions, resolveNetworkOptionsNoConfig, hasArg } from "@/cli/network"
import { Filesystem } from "@/util/filesystem"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"
import type { EventSource } from "@opencode-ai/tui/context/sdk"
import { writeHeapSnapshot } from "v8"
import { ServerAuth } from "@/server/auth"
import { validateSession } from "../tui/validate-session"
import { win32InstallCtrlCGuard } from "@opencode-ai/tui/terminal-win32"
import { listGatedSync, listTrusted, checkTrust } from "@opencode-ai/project/workspace-trust"
import { gatedItems, unchangedSinceTrust } from "@opencode-ai/core/config/gated"
import { TrustGate } from "@/project/trust-gate"
import { Global } from "@opencode-ai/core/global"

declare global {
  const OPENCODE_WORKER_PATH: string
}

type RpcClient = ReturnType<typeof Rpc.client<typeof rpc>>

function createWorkerFetch(client: RpcClient): typeof fetch {
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const body = request.body ? await request.text() : undefined
    const result = await client.call("fetch", {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    })
    if (!result || typeof result.body !== "string" || typeof result.status !== "number") {
      throw new Error(
        `WorkerFetchError: invalid RPC result for ${request.method} ${new URL(request.url).pathname} -- ${result === undefined ? "undefined (worker rejected)" : JSON.stringify(result).slice(0, 200)}`,
      )
    }
    return new Response(result.body, {
      status: result.status,
      headers: result.headers,
    })
  }
  return fn as typeof fetch
}

function createEventSource(client: RpcClient): EventSource {
  return {
    subscribe: async (handler) => {
      return client.on<GlobalEvent>("global.event", (e) => {
        handler(e)
      })
    },
  }
}

async function target() {
  if (typeof OPENCODE_WORKER_PATH !== "undefined") return OPENCODE_WORKER_PATH
  const dist = new URL("./cli/tui/worker.js", import.meta.url)
  if (await Filesystem.exists(fileURLToPath(dist))) return dist
  return new URL("../tui/worker.ts", import.meta.url)
}

async function input(value?: string) {
  const piped = process.stdin.isTTY ? undefined : await Bun.stdin.text()
  if (!value) return piped
  if (!piped) return value
  return piped + "\n" + value
}

export function resolveThreadDirectory(project?: string, envPWD = process.env.PWD, cwd = process.cwd()) {
  const root = Filesystem.resolve(envPWD ?? cwd)
  if (project) return Filesystem.resolve(path.isAbsolute(project) ? project : path.join(root, project))
  return Filesystem.resolve(cwd)
}

// Verbatim copy of the trust.* keys from packages/tui/src/i18n/en.ts. The CLI
// surface does not have an i18n module; reusing the existing English source
// keeps UX/ordering identical to the upstream TUI thread flow without adding
// new i18n keys or wiring a CLI i18n helper.
const TRUST_PROMPT_TEXT = {
  pluginWarn:
    "If malicious plugins exist in this directory, they can execute arbitrary code, read, modify, or exfiltrate your files.",
  dangerousTitleHome: "WARNING: You are about to open your HOME DIRECTORY.",
  dangerousTitleRoot: "WARNING: You are about to open the FILESYSTEM ROOT.",
  dangerousBodyHome:
    "The model will have access to ALL your personal files — SSH keys, credentials, browser profiles, and everything else under your home folder.",
  dangerousBodyRoot:
    "The model will have access to the ENTIRE filesystem — system files, all user data, credentials, and everything on this machine.",
  dangerousAdviceHome: "Unless you have a very specific reason, DO NOT trust your entire home directory.",
  dangerousAdviceRoot: "Unless you have a very specific reason, DO NOT trust the filesystem root.",
  dangerousOptionYes: "I understand the risks, trust for this session",
  dangerousOptionNo: "Exit (recommended)",
} as const

export type WorkspaceTrustPromptResult = boolean

export async function promptWorkspaceTrust(
  directory: string,
): Promise<WorkspaceTrustPromptResult> {
  const prompts = await import("@clack/prompts")
  const { EOL } = await import("os")

  const isRoot = path.parse(directory).root === directory
  const title = isRoot ? TRUST_PROMPT_TEXT.dangerousTitleRoot : TRUST_PROMPT_TEXT.dangerousTitleHome
  const body = isRoot ? TRUST_PROMPT_TEXT.dangerousBodyRoot : TRUST_PROMPT_TEXT.dangerousBodyHome
  const advice = isRoot ? TRUST_PROMPT_TEXT.dangerousAdviceRoot : TRUST_PROMPT_TEXT.dangerousAdviceHome
  prompts.log.warning(
    [
      UI.Style.TEXT_WARNING_BOLD + title + UI.Style.TEXT_NORMAL,
      "",
      directory,
      "",
      body,
      "",
      UI.Style.TEXT_DANGER + TRUST_PROMPT_TEXT.pluginWarn + UI.Style.TEXT_NORMAL,
      "",
      advice,
    ].join(EOL),
  )
  const result = await prompts.select({
    message: "",
    options: [
      { label: TRUST_PROMPT_TEXT.dangerousOptionNo, value: false },
      { label: TRUST_PROMPT_TEXT.dangerousOptionYes, value: true },
    ],
  })
  if (prompts.isCancel(result)) return false
  return result
}

// K4 (ruling 7 Minor 5): an accepted prompt is only as good as the record it
// writes. markTrusted refuses "/", $HOME and home ancestors; report that outcome
// in one line and do not let the caller proceed as trusted.
export async function acceptWorkspaceTrust(directory: string): Promise<boolean> {
  const outcome = await TrustGate.trust(TrustGate.resolveWorktree(directory))
  if (outcome.status !== "refused") return true
  console.error(`refused to trust ${outcome.worktree}: ${outcome.reason}; project code stays disabled`)
  return false
}

// Hordecode-own: the prompt for an ordinary project appears only when its files ask for something that trust would
// grant, lists those keys, and keeps the project restricted unless the user picks otherwise. opencode 1.19.6 has no
// project trust. The home and root warnings above are unchanged.
// A re-prompt after a change names the changed keys first: the user already saw the others.
export async function promptGatedTrust(
  root: string,
  keys: readonly string[],
  changed: readonly string[] = [],
): Promise<boolean> {
  const prompts = await import("@clack/prompts")
  const { EOL } = await import("os")
  prompts.log.info(
    [
      UI.Style.TEXT_HIGHLIGHT_BOLD + "Trust this project?" + UI.Style.TEXT_NORMAL,
      "",
      root,
      "",
      ...gatedTrustLines(keys, changed),
      "",
      "Restricted, these are ignored and your own settings apply.",
      "Trust only if you wrote them or know who did. Change later with: horde trust / horde untrust",
    ].join(EOL),
  )
  const result = await prompts.select({
    message: "",
    initialValue: false,
    options: [
      { label: "Keep restricted", value: false },
      { label: "Trust this project", value: true },
    ],
  })
  return !prompts.isCancel(result) && result
}

export function gatedTrustLines(keys: readonly string[], changed: readonly string[]): string[] {
  const fresh = new Set(changed)
  const rest = keys.filter((key) => !fresh.has(key))
  if (fresh.size === 0) return ["Its files set things that can run code or send your data elsewhere:", ...keys.map((key) => "  " + key)]
  return [
    "Changed or added since you trusted it (these can run code or send your data elsewhere):",
    ...changed.map((key) => "  " + key),
    ...(rest.length ? ["", "Already trusted, unchanged:", ...rest.map((key) => "  " + key)] : []),
  ]
}

/** False means: do not start. A project that is not trusted starts restricted. */
export async function ensureWorkspaceTrusted(
  directory: string,
  skipPrompt: boolean,
  ask: (root: string, keys: readonly string[], changed: readonly string[]) => Promise<boolean> = promptGatedTrust,
): Promise<boolean> {
  if (skipPrompt) return true
  const level = await checkTrust(directory)
  if (level === "dangerous") return promptWorkspaceTrust(directory)
  const root = TrustGate.resolveWorktree(directory)
  const items = gatedItems(root)
  if (level === "trusted" && unchangedSinceTrust(root)) {
    // A record from before the list was kept gets one now, so later additions are asked about.
    if (!listGatedSync()[root] && (await listTrusted()).includes(root)) await TrustGate.trust(root)
    return true
  }
  if (items.length === 0) return true
  const recorded = level === "trusted" ? listGatedSync()[root] : undefined
  const known = new Set(recorded ?? [])
  const changed = recorded ? items.filter((item) => !known.has(item.fingerprint)).map((item) => item.key) : []
  if (await ask(root, items.map((item) => item.key), changed)) await acceptWorkspaceTrust(root)
  return true
}

export const TuiThreadCommand = cmd({
  command: ["$0 [project]", "tui [project]"],
  describe: "start hordecode tui",
  builder: (yargs) =>
    withNetworkOptions(yargs)
      .positional("project", {
        type: "string",
        describe: "path to start hordecode in",
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        type: "string",
        describe: "session id to continue",
      })
      .option("fork", {
        type: "boolean",
        describe: "fork the session when continuing (use with --continue or --session)",
      })
      .option("prompt", {
        type: "string",
        describe: "prompt to use",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("auto", {
        type: "boolean",
        describe: "auto-approve permissions that are not explicitly denied (dangerous!)",
        default: false,
      })
      .option("yolo", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("dangerously-skip-permissions", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("mini", {
        type: "boolean",
        describe: "start the minimal interactive interface",
        default: false,
      })
      .option("replay", {
        type: "boolean",
        hidden: true,
      })
      .option("no-replay", {
        type: "boolean",
        describe: "disable mini session history replay on resume and after resize",
      })
      .option("replay-limit", {
        type: "number",
        describe: "cap visible mini replay to the newest N messages",
      })
      .option("demo", {
        type: "boolean",
        hidden: true,
      })
      .option("trust", {
        type: "boolean",
        describe: "skip workspace trust prompt and trust the directory",
        default: false,
      }),
  handler: async (args) => {
    if (args.replay === true) {
      UI.error("--replay is not supported; replay is enabled by default")
      process.exitCode = 1
      return
    }
    const noReplay = args.replay === false || args.noReplay === true

    if (args.mini) {
      const network = ["--port", "--hostname", "--mdns", "--no-mdns", "--mdns-domain", "--cors"].find((option) =>
        process.argv.some((arg) => arg === option || arg.startsWith(option + "=")),
      )
      if (network) {
        UI.error(`${network} cannot be used with --mini`)
        process.exitCode = 1
        return
      }

      TrustGate._setWarnSink((message) => console.warn(`warning: ${message}`))
      const { runMini } = await import("./run")
      await runMini({
        directory: resolveThreadDirectory(args.project),
        // K4 (ruling 7 Minor 3): --mini must hand --trust to miniGate; the
        // handler otherwise starts the project without a store record.
        trust: args.trust,
        continue: args.continue,
        session: args.session,
        fork: args.fork,
        model: args.model,
        agent: args.agent,
        prompt: args.prompt,
        replay: noReplay ? false : undefined,
        replayLimit: args.replayLimit,
        demo: args.demo,
      })
      return
    }

    const unsupported = [
      ["--no-replay", noReplay],
      ["--replay-limit", args.replayLimit !== undefined],
      ["--demo", args.demo !== undefined],
    ].find((entry) => entry[1])?.[0]
    if (unsupported) {
      UI.error(`${unsupported} requires --mini`)
      process.exitCode = 1
      return
    }

    const unguard = win32InstallCtrlCGuard()
    try {
      const { TuiConfig } = await import("@/config/tui")
      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exitCode = 1
        return
      }

      // Resolve relative --project paths from PWD, then use the real cwd after
      // chdir so the thread and worker share the same directory key.
      const next = resolveThreadDirectory(args.project)
      const file = await target()
      try {
        process.chdir(next)
      } catch {
        UI.error("Failed to change directory to " + next)
        return
      }
      const cwd = Filesystem.resolve(process.cwd())

      // K2: --trust is the non-interactive opt-in; record it before the worker boots
      // so the worker's boot gate reads the same store entry as the prompt path.
      // K3: a refused path is an error, and --trust is not treated as an acceptance.
      if (args.trust) {
        const outcome = await TrustGate.trustDirectory(cwd)
        if (outcome.status === "refused") {
          process.exitCode = 1
          return
        }
      }
      const gateAccepted = await ensureWorkspaceTrusted(cwd, args.trust)
      if (!gateAccepted) return

      // TG1c: explicit TUI signal for server-side notices (trust warnings).
      process.env["HORDECODE_TUI"] = "1"
      // TG1c: warnings produced on the TUI main thread (validateSession, the
      // local plugin host) cannot reach the worker's GlobalBus forwarder; the
      // opentui console captures main-thread console output.
      TrustGate._setWarnSink((message) => console.warn(`warning: ${message}`))
      const worker = new Worker(file, {
        env: Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      })
      const client = Rpc.client<typeof rpc>(worker)
      // A message posted before the worker has evaluated its modules is lost: the module graph
      // awaits at top level (core/src/global.ts, global/src/index.ts, the Log.init in worker.ts)
      // before Rpc.listen runs. Upstream posts right away too (opencode v1.19.4
      // packages/opencode/src/cli/cmd/tui.ts:249-254); the window there is a few mkdir calls.
      // When the terminal answers the theme queries at once, the first bootstrap request went out
      // inside that window and the TUI waited for it until the 15 s bootstrap timeout.
      const ready = new Promise<void>((resolve) => {
        const off = client.on("ready", () => {
          off()
          resolve()
        })
      })
      const reload = () => {
        client.call("reload", undefined).catch(() => {})
      }
      process.on("SIGUSR2", reload)

      let stopped = false
      // The worker carries the whole server; when it ends on its own, every waiting request would wait for good.
      worker.addEventListener("close", () => {
        if (!stopped) client.close(new Error("The background part of Hordecode ended. Restart Hordecode; the session is saved."))
      })
      const stop = async () => {
        if (stopped) return
        stopped = true
        process.off("SIGUSR2", reload)
        // Share the worker shutdown bound with the worker-side drain constants.
        await withTimeout(client.call("shutdown", undefined), TUI_WORKER_SHUTDOWN_TIMEOUT_MS).catch(() => {})
        worker.terminate()
      }

      await withTimeout(ready, 10_000).catch(() => {})
      const buffered = await client.call("trustWarnings", undefined).catch(() => undefined)
      if (buffered)
        for (const message of [...buffered.once, ...buffered.denied]) console.warn(`warning: ${message}`)
      const prompt = await input(args.prompt)
      const config = await TuiConfig.get()

      const network = resolveNetworkOptionsNoConfig(args)
      const external = hasArg("--port") || hasArg("--hostname") || network.mdns === true

      // Fork delta: credentials come back from the worker's listener (generated
      // when none is set); upstream 1.19.6 tui.ts reads ServerAuth.headers() before listening.
      const listener = external ? await client.call("server", network) : undefined
      const headers = listener ? ServerAuth.headers(listener.auth) : undefined

      const transport = listener
        ? {
            url: listener.url,
            fetch: undefined,
            events: undefined,
            headers,
          }
        : {
            url: "http://opencode.internal",
            fetch: createWorkerFetch(client),
            events: createEventSource(client),
          }

      try {
        await validateSession({
          url: transport.url,
          sessionID: args.session,
          directory: cwd,
          fetch: transport.fetch,
          headers,
        })
      } catch (error) {
        UI.error(errorMessage(error))
        process.exitCode = 1
        return
      }

      setTimeout(() => {
        client.call("checkUpgrade", { directory: cwd }).catch(() => {})
      }, 1000).unref?.()

      try {
        const { Effect } = await import("effect")
        const { run } = await import("../tui/layer")
        const { createLegacyTuiPluginHost } = await import("@/plugin/tui/runtime")
        await Effect.runPromise(
          run({
            url: transport.url,
            async onSnapshot() {
              // FORK_DELTA (SF-D2): snapshots belong under the horde log dir, not
              // the launch cwd, and each run gets its own name instead of overwriting.
              const stamp = new Date().toISOString().replace(/[:.]/g, "")
              const tui = writeHeapSnapshot(path.join(Global.Path.log, `tui-${stamp}.heapsnapshot`))
              const server = await client.call("snapshot", undefined)
              return [tui, server]
            },
            config,
            pluginHost: createLegacyTuiPluginHost(),
            // Deadline starts when the renderer is destroyed and covers
            // plugin teardown, the worker stop and any step after them.
            onExit: () => armShutdownDeadline(),
            directory: cwd,
            fetch: transport.fetch,
            headers: transport.headers,
            events: transport.events,
            args: {
              continue: args.continue,
              sessionID: args.session,
              agent: args.agent,
              model: args.model,
              prompt,
              fork: args.fork,
              auto: args.auto || args.yolo || args["dangerously-skip-permissions"],
            },
          }),
        )
      } finally {
        await stop()
      }
    } finally {
      try {
        unguard?.()
      } catch {}
    }
    process.exit()
  },
})
