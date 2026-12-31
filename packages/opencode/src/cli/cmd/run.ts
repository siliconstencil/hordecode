import { PeerPresence } from "@/peer/presence"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { NON_INTERACTIVE_REJECTION } from "../../permission/non-interactive"
import { FSUtil } from "@opencode-ai/core/fs-util"
// Kill tracked detached shell groups on one-shot signal exit; MiMo v0.1.12 packages/opencode/src/cli/cmd/run.ts:727 has no exit cleanup.
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
// CLI entry point for `opencode run` and `opencode --mini`.
//
// Handles three modes:
//   1. Non-interactive (default): sends a single prompt, streams events to
//      stdout, and exits when the session goes idle.
//   2. Interactive local (`opencode --mini`): boots the split-footer direct mode
//      with an in-process server (no external HTTP).
//   3. Interactive attach (`opencode --mini --attach`): connects to a running
//      opencode server and runs interactive mode against it.
//
// Also supports `--command` for slash-command execution, `--format json` for
// raw event streaming, `--continue` / `--session` for session resumption,
// and `--fork` for forking before continuing.
import type { Argv } from "yargs"
import path from "path"
import { pathToFileURL } from "url"
import { open } from "node:fs/promises"
import { Effect } from "effect"
import { UI } from "../ui"
import { effectCmd } from "../effect-cmd"
import { armShutdownWatchdog } from "../run-shutdown"
// Fork: exit drain of in-flight checkpoint writers from MiMo v0.1.11 packages/opencode/src/cli/bootstrap.ts:27.
import { drainCheckpointWriters } from "../checkpoint-drain"
import { CHECKPOINT_DRAIN_SIGNAL_TIMEOUT_MS, installCheckpointDrainSignalHandlers, installRunInterruptSignalHandlers } from "../checkpoint-signal"
// Shared interrupted-run settle for run and serve signal exits.
import { settleInterruptedRun } from "../run-state-settle"
// Fork: the signal exit flushes the last OTLP span batch like packages/opencode/src/index.ts:162.
import { Otlp } from "@opencode-ai/core/observability/otlp"
import { AppRuntime } from "@/effect/app-runtime"
import { PeerIdentity } from "@/peer/identity"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { EOL } from "os"
import { Filesystem } from "@/util/filesystem"
import { createOpencodeClient, type OpencodeClient, type ToolPart } from "@opencode-ai/sdk/v2"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { FormatError, FormatUnknownError } from "../error"
import { readPipedStdin } from "./run-piped-stdin"
import { INTERACTIVE_INPUT_ERROR, resolveInteractiveStdin } from "./run/runtime.stdin"
import { errorMessage } from "@/util/error"

type ModelInput = Parameters<OpencodeClient["session"]["prompt"]>[0]["model"]

function pick(value: string | undefined): ModelInput | undefined {
  if (!value) return undefined
  const [providerID, ...rest] = value.split("/")
  return {
    providerID,
    modelID: rest.join("/"),
  } as ModelInput
}

function resolveRunInput(value?: string, piped?: string): string | undefined {
  if (!value) {
    return piped
  }

  if (!piped) {
    return value
  }

  return value + "\n" + piped
}

type FilePart = {
  type: "file"
  url: string
  filename: string
  mime: string
}

const ATTACH_FILE_MAX_BYTES = 10 * 1024 * 1024
// Bound one-shot signal cleanup; MiMo v0.1.12 packages/opencode/src/cli/cmd/run.ts:727 dies without settling the turn.
const RUN_SIGNAL_CLEANUP_TIMEOUT_MS = 2_000
// The abort RPC waits for the
// session's durable event commit, which retries up to 120 s under a writer
// lock; cap it inside the 2 s signal budget.
const RUN_SIGNAL_ABORT_TIMEOUT_MS = 400

type Inline = {
  icon: string
  title: string
  description?: string
}

type SessionInfo = {
  id: string
  title?: string
  directory?: string
}

function inline(info: Inline) {
  const suffix = info.description ? UI.Style.TEXT_DIM + ` ${info.description}` + UI.Style.TEXT_NORMAL : ""
  UI.println(UI.Style.TEXT_NORMAL + info.icon, UI.Style.TEXT_NORMAL + info.title + suffix)
}

function block(info: Inline, output?: string) {
  UI.empty()
  inline(info)
  if (!output?.trim()) return
  UI.println(output)
  UI.empty()
}

function formatRunError(error: unknown) {
  return FormatError(error) ?? FormatUnknownError(error)
}

async function tool(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    if (next.mode === "block") {
      block(next, next.body)
      return
    }

    inline(next)
  } catch {
    inline({
      icon: "\u2699",
      title: part.tool,
    })
  }
}

async function toolError(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    inline({
      icon: "✗",
      title: `${next.title} failed`,
      ...(next.description && { description: next.description }),
    })
    return
  } catch {
    inline({
      icon: "✗",
      title: `${part.tool} failed`,
    })
  }
}

// Text a non-interactive run returns to the model for a refused permission ask. A doom_loop ask gets none: its
// rejection is meant to stop the repeating call (processor.ts catches only RejectedError there).
export function nonInteractiveRejection(permission: string, patterns: readonly string[]): string | undefined {
  if (permission === "doom_loop") return undefined
  if (permission === "webfetch_local")
    return NON_INTERACTIVE_REJECTION + "Loopback and private addresses are not fetched in a non-interactive run. They are allowed with HORDECODE_WEBFETCH_ALLOW_LOCAL=1 or the permission.webfetch_local config key. Continue without this address."
  if (permission === "session_contact")
    return NON_INTERACTIVE_REJECTION + "Reaching another conversation needs its user's agreement, and nobody can give it in a non-interactive run. The permission.session_contact config key allows it. Continue without that session."
  // Hordecode-own (session_approval consent): answering or pre-approving a child's permission question needs the user.
  if (permission === "session_approval")
    return NON_INTERACTIVE_REJECTION + "Answering a child's permission question needs the user's agreement, and nobody can give it in a non-interactive run. The permission.session_approval config key allows it. Leave the pending question for the user."
  if (permission === "bash_publish")
    return NON_INTERACTIVE_REJECTION + "Pushing and publishing need the user's agreement, and nobody can give it in a non-interactive run. The permission.bash_publish config key allows it. Leave the push or publish to the user and report what is ready."
  const what = patterns.length ? `${permission} (${patterns.join(", ")})` : permission
  return `${NON_INTERACTIVE_REJECTION}permission for ${what} was refused: this is a non-interactive run and nobody can approve it. Continue without this action: use a tool or path the current permissions allow, or report what is blocked.`
}

export const RunCommand = effectCmd({
  command: "run [message..]",
  describe: "run hordecode with a message",
  // --attach connects to a remote server (no local instance needed); the
  // default path runs an in-process server and needs the project instance.
  instance: (args) => !args.attach,
  // For --dir without --attach, load instance for the resolved target dir.
  // The handler also chdirs (preserving the legacy order: chdir → file resolution).
  directory: (args) => (args.dir && !args.attach ? path.resolve(process.cwd(), args.dir) : process.cwd()),
  builder: (yargs: Argv) =>
    yargs
      .positional("message", {
        describe: "message to send; piped input is added to it, or is the message when none is given",
        type: "string",
        array: true,
        default: [],
      })
      .option("command", {
        describe: "the command to run, use message for args",
        type: "string",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        describe: "session id to continue",
        type: "string",
      })
      .option("fork", {
        describe: "fork the session before continuing (requires --continue or --session)",
        type: "boolean",
      })
      .option("share", {
        type: "boolean",
        describe: "deprecated: session sharing was discontinued",
        hidden: true,
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("format", {
        type: "string",
        choices: ["default", "json"],
        default: "default",
        describe: "format: default (formatted) or json (raw JSON events)",
      })
      .option("file", {
        alias: ["f"],
        type: "string",
        array: true,
        describe: "file(s) to attach to message",
      })
      .option("title", {
        type: "string",
        describe: "title for the session (uses truncated prompt if no value provided)",
      })
      .option("attach", {
        type: "string",
        describe: "attach to a running hordecode server (e.g., http://localhost:4096)",
      })
      .option("password", {
        alias: ["p"],
        type: "string",
        describe: "basic auth password (defaults to HORDECODE_SERVER_PASSWORD or OPENCODE_SERVER_PASSWORD)",
      })
      .option("username", {
        alias: ["u"],
        type: "string",
        describe: "basic auth username (defaults to HORDECODE_SERVER_USERNAME, OPENCODE_SERVER_USERNAME or 'hordecode')",
      })
      .option("dir", {
        type: "string",
        describe: "directory to run in, path on remote server if attaching",
      })
      .option("port", {
        type: "number",
        describe: "port for the local server (defaults to random port if no value provided)",
      })
      .option("trust", {
        type: "boolean",
        describe: "trust this project and load its project code (plugins, hooks, tools, MCP, LSP, formatters)",
        default: false,
      })
      .option("variant", {
        type: "string",
        describe: "model variant (provider-specific reasoning effort, e.g., high, max, minimal)",
      })
      .option("thinking", {
        type: "boolean",
        describe: "show thinking blocks",
      })
      .option("mini", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("replay", {
        type: "boolean",
        default: true,
        hidden: true,
        describe: "replay interactive session history on resume and after resize (use --no-replay to disable)",
      })
      .option("replay-limit", {
        type: "number",
        hidden: true,
        describe: "cap visible interactive replay to the newest N messages",
      })
      .option("interactive", {
        alias: ["i"],
        type: "boolean",
        describe: "run in direct interactive split-footer mode",
        default: false,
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
      .option("demo", {
        type: "boolean",
        default: false,
        hidden: true,
        describe: "enable direct interactive demo slash commands; pass one as the message to run it immediately",
      }),
  handler: Effect.fn("Cli.run")(function* (args) {
    const { Agent } = yield* Effect.promise(() => import("@/agent/agent"))
    const { RuntimeFlags } = yield* Effect.promise(() => import("@/effect/runtime-flags"))
    const { InstanceRef } = yield* Effect.promise(() => import("@/effect/instance-ref"))
    const { ServerAuth } = yield* Effect.promise(() => import("@/server/auth"))
    const agentSvc = yield* Agent.Service
    const flags = yield* RuntimeFlags.Service
    const localInstance = yield* InstanceRef
    yield* Effect.promise(async () => {
      const rawMessage = [...args.message, ...(args["--"] || [])].join(" ")
      const interactive = args.mini
      // Hordecode-own (peer relay): a headless run has nobody to show another session's permission ask to.
      if (!interactive && !args.attach) PeerPresence.headless = true
      const auto = args.auto || args.yolo || args["dangerously-skip-permissions"]
      const thinking = interactive ? (args.thinking ?? true) : (args.thinking ?? false)
      const die = (message: string): never => {
        UI.error(message)
        process.exit(1)
      }
      const dieInteractive = (error: unknown): never => {
        if (error instanceof Error && error.message === INTERACTIVE_INPUT_ERROR) {
          die(error.message)
        }

        throw error
      }

      let message = [...args.message, ...(args["--"] || [])]
        .map((arg) => (arg.includes(" ") ? `"${arg.replace(/"/g, '\\"')}"` : arg))
        .join(" ")

      if (interactive && args.command) {
        die("--mini cannot be used with --command")
      }

      if (interactive && args._?.[0] !== "mini") {
        die("--mini must be used without the run subcommand")
      }

      if (args.demo && !interactive) {
        die("--demo requires --mini")
      }

      if (interactive && args.format === "json") {
        die("--mini cannot be used with --format json")
      }

      if (args["replay-limit"] !== undefined && !interactive) {
        die("--replay-limit requires --mini")
      }

      if (
        args["replay-limit"] !== undefined &&
        (!Number.isInteger(args["replay-limit"]) || args["replay-limit"] <= 0)
      ) {
        die("--replay-limit must be a positive integer")
      }

      if (interactive && !process.stdout.isTTY) {
        die("--mini requires a TTY stdout")
      }

      if (interactive) {
        try {
          resolveInteractiveStdin().cleanup?.()
        } catch (error) {
          dieInteractive(error)
        }
      }

      const replay = args.replay === false ? false : args.replay || args["replay-limit"] !== undefined

      const root = Filesystem.resolve(process.env.PWD ?? process.cwd())
      const directory = (() => {
        if (!args.dir) return args.attach ? undefined : root
        if (args.attach) return args.dir

        try {
          process.chdir(path.isAbsolute(args.dir) ? args.dir : path.join(root, args.dir))
          return process.cwd()
        } catch {
          UI.error("Failed to change directory to " + args.dir)
          process.exit(1)
        }
      })()
      const attachHeaders = args.attach
        ? ServerAuth.headers({ password: args.password, username: args.username })
        : undefined
      const attachSDK = (dir?: string) => {
        return createOpencodeClient({
          baseUrl: args.attach!,
          directory: dir,
          headers: attachHeaders,
        })
      }

      const files: FilePart[] = []
      if (args.file) {
        const list = Array.isArray(args.file) ? args.file : [args.file]

        for (const filePath of list) {
          const resolvedPath = path.resolve(args.attach ? root : (directory ?? root), filePath)
          if (!(await Filesystem.exists(resolvedPath))) {
            UI.error(`File not found: ${filePath}`)
            process.exit(1)
          }

          const stat = Filesystem.stat(resolvedPath)
          const isDirectory = stat?.isDirectory() ?? false
          if (args.attach && isDirectory) {
            UI.error(`Cannot attach local directory without a shared filesystem: ${filePath}`)
            process.exit(1)
          }

          const content = await (async () => {
            if (!args.attach) return
            const handle = await open(resolvedPath, "r")
            try {
              const opened = await handle.stat()
              if (!opened.isFile() || Number(opened.size) > ATTACH_FILE_MAX_BYTES) {
                UI.error(`Cannot attach local file larger than 10 MiB or a special file: ${filePath}`)
                process.exit(1)
              }
              if (opened.size === 0) return Buffer.alloc(0)
              const buffer = Buffer.alloc(Number(opened.size))
              let offset = 0
              while (offset < buffer.length) {
                const read = await handle.read(buffer, offset, buffer.length - offset, offset)
                if (read.bytesRead === 0) break
                offset += read.bytesRead
              }
              return buffer.subarray(0, offset)
            } finally {
              await handle.close()
            }
          })()
          const detected = FSUtil.mimeType(resolvedPath)
          const text = content?.toString("utf8")
          const mime = !args.attach
            ? isDirectory
              ? "application/x-directory"
              : "text/plain"
            : content && text !== undefined && Buffer.from(text, "utf8").equals(content)
              ? "text/plain"
              : detected

          files.push({
            type: "file",
            url: content ? `data:${mime};base64,${content.toString("base64")}` : pathToFileURL(resolvedPath).href,
            filename: path.basename(resolvedPath),
            mime,
          })
        }
      }

      const piped = process.stdin.isTTY
        ? undefined
        : await readPipedStdin(process.stdin, { bounded: Boolean(message.trim() || args.command) })
      message = resolveRunInput(message, piped) ?? ""
      const initialInput = resolveRunInput(rawMessage, piped)

      if (message.trim().length === 0 && !args.command && !interactive) {
        UI.error("You must provide a message or a command")
        process.exit(1)
      }

      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        process.exit(1)
      }

      const rules: PermissionV1.Ruleset = interactive
        ? []
        : [
            {
              permission: "question",
              action: "deny",
              pattern: "*",
            },
            {
              permission: "plan_enter",
              action: "deny",
              pattern: "*",
            },
            {
              permission: "plan_exit",
              action: "deny",
              pattern: "*",
            },
          ]

      function title() {
        if (args.title === undefined) return
        if (args.title !== "") return args.title
        return message.slice(0, 50) + (message.length > 50 ? "..." : "")
      }

      async function session(sdk: OpencodeClient): Promise<SessionInfo | undefined> {
        if (args.session) {
          const current = await sdk.session
            .get({
              sessionID: args.session,
            })
            .catch(() => undefined)

          if (!current?.data) {
            UI.error("Session not found")
            process.exit(1)
          }

          if (args.fork) {
            const forked = await sdk.session.fork({
              sessionID: args.session,
            })
            const id = forked.data?.id
            if (!id) {
              return
            }

            return {
              id,
              title: forked.data?.title ?? current.data.title,
              directory: forked.data?.directory ?? current.data.directory,
            }
          }

          return {
            id: current.data.id,
            title: current.data.title,
            directory: current.data.directory,
          }
        }

        const base = args.continue ? (await sdk.session.list()).data?.find((item) => !item.parentID) : undefined

        if (base && args.fork) {
          const forked = await sdk.session.fork({
            sessionID: base.id,
          })
          const id = forked.data?.id
          if (!id) {
            return
          }

          return {
            id,
            title: forked.data?.title ?? base.title,
            directory: forked.data?.directory ?? base.directory,
          }
        }

        if (base) {
          return {
            id: base.id,
            title: base.title,
            directory: base.directory,
          }
        }

        const name = title()
        const result = await sdk.session.create({
          title: name,
          permission: [...rules],
        })
        const id = result.data?.id
        if (!id) {
          // Not "Session not found": the server says why it could not make one (a full disk, a broken config).
          UI.error(`The session could not be created: ${errorMessage(result.error)}`)
          process.exit(1)
        }

        return {
          id,
          title: result.data?.title ?? name,
          directory: result.data?.directory,
        }
      }

      async function share(_sdk: OpencodeClient, _sessionID: string) {
        if (args.share) UI.println(UI.Style.TEXT_DANGER_BOLD + "!  Session sharing has been discontinued")
      }

      async function createFreshSession(
        sdk: OpencodeClient,
        input: { agent: string | undefined; model: ModelInput | undefined; variant: string | undefined },
      ): Promise<SessionInfo> {
        const result = await sdk.session.create({
          title: args.title !== undefined && args.title !== "" ? args.title : undefined,
          agent: input.agent,
          model: input.model
            ? {
                providerID: input.model.providerID,
                id: input.model.modelID,
                variant: input.variant,
              }
            : undefined,
          permission: [...rules],
        })
        const id = result.data?.id
        if (!id) {
          throw new Error("Failed to create session")
        }

        void share(sdk, id).catch(() => {})
        return {
          id,
          title: result.data?.title,
        }
      }

      async function current(sdk: OpencodeClient): Promise<string> {
        if (!args.attach) {
          return directory ?? root
        }

        const next = await sdk.path
          .get()
          .then((x) => x.data?.directory)
          .catch(() => undefined)
        if (next) {
          return next
        }

        UI.error("Failed to resolve remote directory")
        process.exit(1)
      }

      async function localAgent() {
        if (!args.agent) return undefined
        const name = args.agent

        // K3: agent lookup reads the instance the gate booted (InstanceRef is the
        // store.load context), never the cwd fallback at effect/instance-state.ts:17-38.
        // Upstream v1.19.5 cli/cmd/run.ts:585 reads the same instance without a gate.
        const entry = await Effect.runPromise(
          agentSvc.get(name).pipe(Effect.provideService(InstanceRef, localInstance)),
        )
        if (!entry) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" not found. Falling back to default agent`,
          )
          return undefined
        }
        if (entry.mode === "subagent") {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" is a subagent, not a primary agent. Falling back to default agent`,
          )
          return undefined
        }
        return name
      }

      async function attachAgent(sdk: OpencodeClient) {
        if (!args.agent) return undefined
        const name = args.agent

        const modes = await sdk.app
          .agents(undefined, { throwOnError: true })
          .then((x) => x.data ?? [])
          .catch(() => undefined)

        if (!modes) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `failed to list agents from ${args.attach}. Falling back to default agent`,
          )
          return undefined
        }

        const agent = modes.find((a) => a.name === name)
        if (!agent) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" not found. Falling back to default agent`,
          )
          return undefined
        }

        if (agent.mode === "subagent") {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" is a subagent, not a primary agent. Falling back to default agent`,
          )
          return undefined
        }

        return name
      }

      async function pickAgent(sdk: OpencodeClient) {
        if (!args.agent) return undefined
        if (args.attach) {
          return attachAgent(sdk)
        }

        return localAgent()
      }

      async function execute(sdk: OpencodeClient) {
        // Fork delta: without credentials no opencode public tier is offered, so a
        // fresh install can have zero usable providers; say so instead of failing
        // inside the server (packages/core/src/provider/provider.ts defaultModel).
        if (!args.model) {
          const providers = await sdk.config.providers()
          const usable = providers.data?.providers.some((item) => Object.keys(item.models).length > 0)
          if (!usable) {
            UI.error("No provider configured. Run `horde providers` to connect one.")
            process.exit(1)
          }
        }
        const sess = await session(sdk)
        if (!sess?.id) {
          UI.error("Session not found")
          process.exit(1)
        }
        const sessionID = sess.id

        function emit(type: string, data: Record<string, unknown>) {
          if (args.format === "json") {
            process.stdout.write(
              JSON.stringify({
                type,
                timestamp: Date.now(),
                sessionID,
                ...data,
              }) + EOL,
            )
            return true
          }
          return false
        }

        // Consume one subscribed event stream for the active session and mirror it
        // to stdout/UI. `client` is passed explicitly because attach mode may
        // rebind the SDK to the session's directory after the subscription is
        // created, and replies issued from inside the loop must use that client.
        async function loop(client: OpencodeClient, events: Awaited<ReturnType<typeof sdk.event.subscribe>>) {
          const toggles = new Map<string, boolean>()
          const sessions = new Set([sessionID])
          let error: string | undefined

          for await (const event of events.stream) {
            if (event.type === "session.created" && event.properties.info.parentID) {
              if (sessions.has(event.properties.info.parentID)) sessions.add(event.properties.info.id)
            }

            if (
              event.type === "message.updated" &&
              event.properties.sessionID === sessionID &&
              event.properties.info.role === "assistant" &&
              args.format !== "json" &&
              toggles.get("start") !== true
            ) {
              UI.empty()
              UI.println(`> ${event.properties.info.agent} · ${event.properties.info.modelID}`)
              UI.empty()
              toggles.set("start", true)
            }

            if (event.type === "message.part.updated") {
              const part = event.properties.part
              if (part.sessionID !== sessionID) continue

              if (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")) {
                if (emit("tool_use", { part })) continue
                if (part.state.status === "completed") {
                  await tool(part)
                  continue
                }
                await toolError(part)
                UI.error(part.state.error)
              }

              if (
                part.type === "tool" &&
                part.tool === "task" &&
                part.state.status === "running" &&
                args.format !== "json"
              ) {
                if (toggles.get(part.id) === true) continue
                await tool(part)
                toggles.set(part.id, true)
              }

              if (part.type === "step-start") {
                if (emit("step_start", { part })) continue
              }

              if (part.type === "step-finish") {
                if (emit("step_finish", { part })) continue
              }

              if (part.type === "text" && part.time?.end) {
                if (emit("text", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                if (!process.stdout.isTTY) {
                  process.stdout.write(text + EOL)
                  continue
                }
                UI.empty()
                UI.println(text)
                UI.empty()
              }

              if (part.type === "reasoning" && part.time?.end && thinking) {
                if (emit("reasoning", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                const line = `Thinking: ${text}`
                if (process.stdout.isTTY) {
                  UI.empty()
                  UI.println(`${UI.Style.TEXT_DIM}\u001b[3m${line}\u001b[0m${UI.Style.TEXT_NORMAL}`)
                  UI.empty()
                  continue
                }
                process.stdout.write(line + EOL)
              }
            }

            if (event.type === "session.error") {
              const props = event.properties
              if (props.sessionID !== sessionID || !props.error) continue
              let err = String(props.error.name)
              if ("data" in props.error && props.error.data && "message" in props.error.data) {
                err = String(props.error.data.message)
              }
              error = error ? error + EOL + err : err
              if (emit("error", { error: props.error })) continue
              UI.error(err)
            }

            if (
              event.type === "session.status" &&
              event.properties.sessionID === sessionID &&
              event.properties.status.type === "idle"
            ) {
              break
            }

            // Hordecode-own: a wait for a rate limit or a busy provider looked like a hang (upstream 1.19.6 prints nothing).
            if (event.type === "session.status" && event.properties.sessionID === sessionID && event.properties.status.type === "retry") {
              const { message, attempt, next } = event.properties.status
              const seconds = Math.max(0, Math.ceil((next - Date.now()) / 1000))
              process.stderr.write(`Waiting ${seconds} s, then trying again (attempt ${attempt}): ${message}${EOL}`)
            }

            if (event.type === "permission.asked") {
              const permission = event.properties
              if (!sessions.has(permission.sessionID)) continue

              const forced = "forced" in permission && permission.forced === true
              if (auto && !forced) {
                await client.permission.reply({
                  requestID: permission.id,
                  reply: "once",
                  automatic: true,
                })
              } else {
                UI.println(
                  UI.Style.TEXT_WARNING_BOLD + "!",
                  UI.Style.TEXT_NORMAL +
                    `permission requested: ${permission.permission} (${permission.patterns.join(", ")}); ${
                      forced ? "forced ask cannot be auto-approved" : "auto-rejecting"
                    }`,
                )
                const rejection = nonInteractiveRejection(permission.permission, permission.patterns)
                await client.permission.reply({
                  requestID: permission.id,
                  reply: "reject",
                  // Fork delta (upstream 1.19.6 run.ts:806-809 rejects with no message, which ends the step as a
                  // RejectedError): a message makes every rejection a correction, so the model gets an error result
                  // for that call and the turn continues without the refused action.
                  ...(rejection ? { message: rejection } : {}),
                })
              }
            }
          }
          return error
        }
        const cwd = args.attach ? (directory ?? sess.directory ?? (await current(sdk))) : (directory ?? root)
        const client = args.attach ? attachSDK(cwd) : sdk

        // Validate agent if specified
        const agent = await pickAgent(client)

        await share(client, sessionID)

        if (!interactive) {
          // Report failed MCP servers on stderr in run mode; TUI shows them,
          // MiMo v0.1.12 packages/opencode/src/cli/cmd/run.ts:727 does not.
          const mcpStatus = await client.mcp.status({ wait: "true" }).catch(() => undefined)
          for (const [name, status] of Object.entries(mcpStatus?.data ?? {})) {
            if (status.status !== "failed") continue
            const error = status.error.replace(/\s+/g, " ").trim()
            process.stderr.write(`Warning: MCP server "${name}" failed to start${error ? `: ${error}` : ""}\n`)
          }
          let interrupted = false
          let cleanup: Promise<unknown> = Promise.resolve()
          // Settle interrupted tool parts, run state, and supervisor rows directly on
          // SIGINT/SIGTERM, bounded under 5s; the first settle uses a short 100 ms
          // busy_timeout so it waits for the killed tool child to release the lock while
          // bounding signal latency; MiMo v0.1.12 packages/opencode/src/cli/cmd/run.ts:727
          // exits mid-turn with no cleanup.
          // The registry instance id is read ahead of the signal so the handler stays synchronous.
          let supervisorInstanceID: string | undefined
          void AppRuntime.runPromise(
            SupervisorRegistryService.Service.use((registry) => Effect.succeed(registry.instanceID)),
          ).then(
            (id) => {
              supervisorInstanceID = id
            },
            () => undefined,
          )
          const settleLocalRunState = (busyTimeoutMs: number) => {
            if (args.attach) return
            settleInterruptedRun({
              sessionID: sessionID as SessionID,
              owner: PeerIdentity.id,
              supervisorInstanceID,
              busyTimeoutMs,
            })
          }
          const removeInterruptHandlers = installRunInterruptSignalHandlers({
            interrupt: () => {
              interrupted = true
              const deadline = Date.now() + RUN_SIGNAL_CLEANUP_TIMEOUT_MS
              // Keep abort inside the 2 s
              // signal budget so the final settle still fits after it.
              const remaining = () => Math.max(0, deadline - Date.now())
              const bound = <T>(work: Promise<T>, fallback: T, timeoutMs: number) =>
                Promise.race([
                  work,
                  new Promise<T>((resolve) =>
                    setTimeout(() => resolve(fallback), Math.min(timeoutMs, remaining())),
                  ),
                ])
              // Settle before any await: a repeat signal (GNU timeout sends the pid
              // signal then the group signal back to back) can exit at once.
              const killed = CrossSpawnSpawner.killTrackedProcessGroups().catch(() => undefined)
              settleLocalRunState(100)
              cleanup = (async () => {
                await bound(killed, undefined, remaining())
                await bound(
                  Promise.resolve()
                    .then(() => client.session.abort({ sessionID }))
                    .then(
                      () => undefined,
                      () => undefined,
                    ),
                  undefined,
                  RUN_SIGNAL_ABORT_TIMEOUT_MS,
                )
                settleLocalRunState(Math.min(1000, remaining()))
              })()
              return cleanup
            },
            exit: (code) => {
              process.exitCode = code
              void Otlp.flush().finally(() => process.exit(code))
            },
          })
          try {
            const events = await client.event.subscribe()
            const completed = loop(client, events).catch((e) => {
              console.error(e)
              process.exitCode = 1
              return e
            })
            async function finish() {
              if (args.attach) return
              const error = await completed
              if (interrupted) {
                await cleanup
                return
              }
              if (error) process.exitCode = 1
            }

            if (args.command) {
              const result = await client.session.command({
                sessionID,
                agent,
                model: args.model,
                command: args.command,
                arguments: message,
                variant: args.variant,
              })
              if (interrupted) {
                await cleanup
                return
              }
              if (result.error) {
                if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
                process.exitCode = 1
                return
              }
              await finish()
              return
            }

            const model = pick(args.model)
            const result = await client.session.prompt({
              sessionID,
              agent,
              model,
              variant: args.variant,
              parts: [...files, { type: "text", text: message }],
            })
            if (interrupted) {
              await cleanup
              return
            }
            if (result.error) {
              if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
              process.exitCode = 1
              return
            }
            await finish()
            return
          } catch (error) {
            if (!interrupted) throw error
            await cleanup
          } finally {
            removeInterruptHandlers()
          }
          return
        }

        const model = pick(args.model)
        const { runInteractiveMode } = await import("./run/runtime")
        try {
          await runInteractiveMode({
            sdk: client,
            directory: cwd,
            sessionID,
            sessionTitle: sess.title,
            resume: Boolean(args.session || args.continue) && !args.fork,
            replay,
            replayLimit: args["replay-limit"],
            agent,
            model,
            variant: args.variant,
            files,
            initialInput,
            createSession: createFreshSession,
            thinking,
            backgroundSubagents: flags.experimentalBackgroundSubagents,
            demo: args.demo,
          })
        } catch (error) {
          dieInteractive(error)
        }
        return
      }

      if (interactive && !args.attach && !args.session && !args.continue) {
        const model = pick(args.model)
        const { runInteractiveLocalMode } = await import("./run/runtime")
        const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { Server } = await import("@/server/server")
          const request = new Request(input, init)
          const headers = new Headers(request.headers)
          const auth = ServerAuth.header()
          if (auth) headers.set("Authorization", auth)
          return Server.Default().app.fetch(new Request(request, { headers }))
        }) as typeof globalThis.fetch

        try {
          return await runInteractiveLocalMode({
            directory: directory ?? root,
            fetch: fetchFn,
            resolveAgent: localAgent,
            session,
            share,
            createSession: createFreshSession,
            agent: args.agent,
            model,
            variant: args.variant,
            replay,
            replayLimit: args["replay-limit"],
            files,
            initialInput,
            thinking,
            backgroundSubagents: flags.experimentalBackgroundSubagents,
            demo: args.demo,
          })
        } catch (error) {
          dieInteractive(error)
        }
      }

      if (args.attach) {
        const sdk = attachSDK(directory)
        return await execute(sdk)
      }

      const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const { Server } = await import("@/server/server")
        const request = new Request(input, init)
        const headers = new Headers(request.headers)
        const auth = ServerAuth.header()
        if (auth) headers.set("Authorization", auth)
        return Server.Default().app.fetch(new Request(request, { headers }))
      }) as typeof globalThis.fetch
      const sdk = createOpencodeClient({
        baseUrl: "http://opencode.internal",
        fetch: fetchFn,
        directory,
      })
      await execute(sdk)
    })
    // Fork: exit drain of in-flight checkpoint writers from MiMo v0.1.11 packages/opencode/src/cli/bootstrap.ts:27.
    // The signal handlers cover the drain window only. During the run a Ctrl+C
    // keeps the default disposition (the process dies at once), because the
    // session cancel would take the writer child down with it.
    const removeSignalHandlers = installCheckpointDrainSignalHandlers({
      drain: () =>
        AppRuntime.runPromise(
          drainCheckpointWriters({ timeoutMs: CHECKPOINT_DRAIN_SIGNAL_TIMEOUT_MS }).pipe(
            Effect.catchCause(() => Effect.void),
          ),
        ),
      exit: (code) => {
        void Otlp.flush().finally(() => process.exit(code))
      },
    })
    // The answer is out, but the process may stay for a minute; without a word that reads as a hang.
    const notice = setTimeout(() => process.stderr.write("Finishing background work. Ctrl+C ends it now." + EOL), 3_000)
    try {
      yield* drainCheckpointWriters()
    } finally {
      clearTimeout(notice)
      removeSignalHandlers()
    }
  // Bound the unbounded dispose in effect-cmd.ts; upstream v1.19.5 cli/cmd/tui.ts:265 uses withTimeout(..., 5000) for the worker.
  }, Effect.ensuring(Effect.sync(() => void armShutdownWatchdog()))),
})

type MiniCommandInput = {
  directory?: string
  attach?: string
  password?: string
  username?: string
  continue?: boolean
  session?: string
  fork?: boolean
  model?: string
  agent?: string
  prompt?: string
  replay?: boolean
  replayLimit?: number
  demo?: boolean
  trust?: boolean
}

// K3: runMini hands the yargs handler a constructed args object, so it takes the
// CLI gate entry itself instead of relying on yargs to invoke effectCmd. miniGate
// resolves the same directory the run command resolves; enterMiniProject boots it
// through the same store.load the handler repeats (cached), so the --mini path is
// behind the trust decision before its config load can write.
// Upstream v1.19.5 cli/cmd/run.ts:968-1002 passes the handler through unchanged.
// K3: returns null when --trust was refused, so the caller exits non-zero with the
// one line trustDirectory printed instead of booting the project anyway.
export async function miniGate(input: MiniCommandInput): Promise<string | null | undefined> {
  if (input.attach) return undefined
  const directory = input.directory ? path.resolve(process.cwd(), input.directory) : process.cwd()
  // K3: --trust is recorded before either boot, so the boot decision and the
  // config loader's mayWrite see it. Upstream v1.19.5 has no trust flag at all.
  const { recordTrust } = await import("../effect-cmd")
  const outcome = await recordTrust(directory, input.trust === true)
  if (outcome?.status === "refused") {
    process.exitCode = 1
    return null
  }
  return directory
}

export async function enterMiniProject(input: MiniCommandInput) {
  const directory = await miniGate(input)
  if (directory === null) return null
  if (!directory) return undefined
  const { enterProject } = await import("../effect-cmd")
  return enterProject(directory)
}

export async function runMini(input: MiniCommandInput) {
  if (!RunCommand.handler) throw new Error("Mini command handler is unavailable")
  // K3: the gate/boot runs before the handler body. runMini already recorded
  // --trust, so the handler keeps its own trust flag off to avoid a second print.
  if ((await enterMiniProject(input)) === null) return
  await RunCommand.handler({
    $0: "opencode",
    _: ["mini"],
    message: input.prompt ? [input.prompt] : [],
    command: undefined,
    continue: input.continue,
    session: input.session,
    fork: input.fork,
    share: undefined,
    model: input.model,
    agent: input.agent,
    format: "default",
    file: undefined,
    title: undefined,
    attach: input.attach,
    password: input.password,
    username: input.username,
    dir: input.directory,
    port: undefined,
    variant: undefined,
    thinking: undefined,
    mini: true,
    interactive: false,
    replay: input.replay ?? true,
    "replay-limit": input.replayLimit,
    replayLimit: input.replayLimit,
    auto: false,
    yolo: false,
    "dangerously-skip-permissions": false,
    dangerouslySkipPermissions: false,
    demo: input.demo ?? false,
    trust: false,
  })
}
