import path from "node:path"
import { pathToFileURL } from "node:url"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Client, type ClientOptions } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { ObservingStdioTransport } from "./stdio-observe"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  ListRootsRequestSchema,
  type LoggingMessageNotification,
  LoggingMessageNotificationSchema,
  type Tool as MCPToolDef,
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Config } from "@/config/config"
import { TrustGate } from "@/project/trust-gate"
import { ConfigMCPV1 } from "@opencode-ai/core/v1/config/mcp"
import { NamedError } from "@opencode-ai/core/util/error"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { withTimeout } from "@/util/timeout"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { McpOAuthPendingProvider, McpOAuthProvider, OAUTH_CALLBACK_PATH } from "./oauth-provider"
import { McpOAuthCallback } from "./oauth-callback"
import { McpAuth } from "./auth"
import { EventV2Bridge } from "@/event-v2-bridge"
// MCP background notices.
import { Notice } from "@opencode-ai/core/notice"
import { NoticeNode } from "@/effect/notice-node"
import { TuiEvent } from "@/server/tui-event"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Context, Schema, Stream } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import { InstanceState } from "@/effect/instance-state"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { withoutCredentials } from "@opencode-ai/core/util/credential-env"
import { McpCatalog } from "./catalog"
import { McpTimeout, type Timeouts } from "./timeout"
import { McpReconnect } from "./reconnect"
import { McpEvent } from "@opencode-ai/schema/mcp-event"
import { McpBrowser } from "./browser"

const CLIENT_OPTIONS = {
  capabilities: {
    // https://github.com/anomalyco/opencode/issues/11948
    // sampling: {},
    // https://github.com/anomalyco/opencode/issues/23066
    // elicitation: {},
    // https://github.com/anomalyco/opencode/issues/2308
    roots: {},
    // https://github.com/anomalyco/opencode/issues/28567
    // tasks: {},
  },
} satisfies ClientOptions

export const Resource = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  client: Schema.String,
}).annotate({ identifier: "McpResource" })
export type Resource = Schema.Schema.Type<typeof Resource>

export const ToolsChanged = McpEvent.ToolsChanged
export const StatusChanged = McpEvent.StatusChanged

export const BrowserOpenFailed = McpEvent.BrowserOpenFailed

export const Failed = NamedError.create("MCPFailed", {
  name: Schema.String,
})

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("MCP.NotFoundError", {
  name: Schema.String,
}) {}

// Hordecode-own: a prompt or resource request the server refused, with the server's own text. Upstream opencode
// 1.19.6 packages/opencode/src/mcp/index.ts withClient logs it and returns undefined.
export class RequestError extends Schema.TaggedErrorClass<RequestError>()("MCP.RequestError", {
  server: Schema.String,
  message: Schema.String,
}) {}

type MCPClient = Client

function createClient(directory: string) {
  // FORK_DELTA: upstream opencode 1.19.6 packages/opencode/src/mcp/index.ts:76 names the client
  // "opencode"; MCP servers see this name.
  const client = new Client({ name: "hordecode", version: InstallationVersion }, CLIENT_OPTIONS)
  client.setRequestHandler(ListRootsRequestSchema, () =>
    Promise.resolve({ roots: [{ uri: pathToFileURL(directory).href }] }),
  )
  return client
}

const StatusConnected = Schema.Struct({ status: Schema.Literal("connected") }).annotate({
  identifier: "MCPStatusConnected",
})
const REMOTE_CHECK_MS = 30_000
const REMOTE_CHECK_TIMEOUT_MS = 10_000
const LOST_RETRY_MS = 60_000

// Hordecode-own: what a status request sees while a server is still starting; it no longer waits for the slowest one.
const StatusPending = Schema.Struct({ status: Schema.Literal("pending") }).annotate({
  identifier: "MCPStatusPending",
})
const StatusDisabled = Schema.Struct({ status: Schema.Literal("disabled") }).annotate({
  identifier: "MCPStatusDisabled",
})
const StatusFailed = Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }).annotate({
  identifier: "MCPStatusFailed",
})
const StatusNeedsAuth = Schema.Struct({ status: Schema.Literal("needs_auth") }).annotate({
  identifier: "MCPStatusNeedsAuth",
})
const StatusNeedsClientRegistration = Schema.Struct({
  status: Schema.Literal("needs_client_registration"),
  error: Schema.String,
}).annotate({ identifier: "MCPStatusNeedsClientRegistration" })

export const Status = Schema.Union([
  StatusConnected,
  StatusPending,
  StatusDisabled,
  StatusFailed,
  StatusNeedsAuth,
  StatusNeedsClientRegistration,
]).annotate({ identifier: "MCPStatus", discriminator: "status" })
export type Status = Schema.Schema.Type<typeof Status>

// Store transports for OAuth servers to allow finishing auth
type TransportWithAuth = StreamableHTTPClientTransport | SSEClientTransport
const pendingOAuthTransports = new Map<string, { transport: TransportWithAuth; provider?: McpOAuthPendingProvider }>()

// Prompt cache types
type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
type ResourceTemplateInfo = Awaited<ReturnType<MCPClient["listResourceTemplates"]>>["resourceTemplates"][number]
type McpEntry = NonNullable<ConfigV1.Info["mcp"]>[string]

function isMcpConfigured(entry: McpEntry): entry is ConfigMCPV1.Info {
  return typeof entry === "object" && entry !== null && "type" in entry
}

function remoteURL(value: string) {
  if (URL.canParse(value)) return new URL(value)
}

interface CreateResult {
  mcpClient?: MCPClient
  status: Status
  defs?: MCPToolDef[]
  instructions?: string
}

interface AuthResult {
  authorizationUrl: string
  oauthState: string
  client?: MCPClient
}

// --- Effect Service ---

interface State {
  config: Record<string, ConfigMCPV1.Info>
  status: Record<string, Status>
  clients: Record<string, MCPClient>
  defs: Record<string, MCPToolDef[]>
  instructions: Record<string, string>
  // K5: names the state builder refused because their code source is outside every
  // trusted root. Kept so the later entrances (connect/enable, auth) ask the same
  // question instead of re-resolving the static config and spawning the command.
  denied: Record<string, true>
  // Servers whose connection ended on its own. Their tools and instructions stay listed until reconnecting is given up:
  // taking them out and back would change the prompt prefix twice and lose the provider cache.
  dropped: Record<string, Dropped>
  /** Per server: background attempts used since it was last stable, and when the current connection began. */
  health: Record<string, { attempts: number; since: number }>
  /** Per remote server: when it was last checked for a status request. */
  checked: Record<string, number>
  /** Done when every configured server has answered or failed. */
  ready: Deferred.Deferred<void>
  disposed: boolean
}

interface Dropped {
  readonly client: MCPClient
}

export interface ServerInstructions {
  name: string
  instructions: string
  tools: string[]
}

/** An MCP tool in its native shape; consumers adapt it to their own tool format. */
export interface McpTool {
  /** Shared cached definition; consumers must copy rather than mutate it. */
  readonly def: MCPToolDef
  readonly client: MCPClient
  readonly server: string
  readonly timeouts: Timeouts
  /** The client to call now: `client` may have dropped and been replaced since the tools were listed. */
  readonly live?: () => Promise<MCPClient>
}

export interface Interface {
  /** Waits until every configured server has answered or failed, unless `wait` is false. */
  readonly status: (input?: { wait?: boolean }) => Effect.Effect<Record<string, Status>>
  readonly clients: () => Effect.Effect<Record<string, MCPClient>>
  readonly instructions: () => Effect.Effect<ServerInstructions[]>
  readonly tools: () => Effect.Effect<Record<string, McpTool>>
  readonly prompts: (input?: { wait?: boolean }) => Effect.Effect<Record<string, PromptInfo & { client: string }>>
  readonly resources: (clientName?: string) => Effect.Effect<Record<string, ResourceInfo & { client: string }>>
  readonly resourceTemplates: (
    clientName?: string,
  ) => Effect.Effect<Record<string, ResourceTemplateInfo & { client: string }>>
  readonly add: (name: string, mcp: ConfigMCPV1.Info) => Effect.Effect<{ status: Record<string, Status> | Status }>
  readonly connect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly disconnect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly getPrompt: (
    clientName: string,
    name: string,
    args?: Record<string, string>,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["getPrompt"]>>, RequestError>
  readonly readResource: (
    clientName: string,
    resourceUri: string,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["readResource"]>>, RequestError>
  readonly startAuth: (
    mcpName: string,
  ) => Effect.Effect<{ authorizationUrl: string; oauthState: string }, NotFoundError>
  readonly authenticate: (
    mcpName: string,
    onAuthorization?: (authorizationUrl: string) => void,
  ) => Effect.Effect<Status, NotFoundError>
  readonly finishAuth: (mcpName: string, authorizationCode: string) => Effect.Effect<Status, NotFoundError>
  readonly removeAuth: (mcpName: string) => Effect.Effect<void>
  readonly supportsOAuth: (mcpName: string) => Effect.Effect<boolean, NotFoundError>
  readonly hasStoredTokens: (mcpName: string) => Effect.Effect<boolean>
  readonly getAuthStatus: (mcpName: string) => Effect.Effect<AuthStatus>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MCP") {}

export const use = serviceUse(Service)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const auth = yield* McpAuth.Service
    const events = yield* EventV2Bridge.Service
    const browser = yield* McpBrowser.Service
    // MCP unavailable/closed/recovered notes.
    const cfgSvc = yield* Config.Service
    const notice = yield* Notice.Service
    const noticesEnabled = cfgSvc.get().pipe(
      Effect.map((cfg) => cfg.notices !== false),
      Effect.catchCause(() => Effect.succeed(true)),
    )
    const noteUnavailable = (key: string, message: string) =>
      noticesEnabled.pipe(Effect.flatMap((enabled) => notice.note(`mcp:${key}`, { enabled, message })))
    const noteRecovered = (key: string) =>
      noticesEnabled.pipe(
        Effect.flatMap((enabled) =>
          Effect.all(
            [
              notice.recovered(`mcp:${key}`, { enabled, message: `MCP server ${key} reconnected` }),
              notice.recovered(`mcp:${key}:closed`, { enabled, message: `MCP server ${key} reconnected` }),
            ],
            { discard: true },
          ),
        ),
      )

    type Transport = ObservingStdioTransport | StreamableHTTPClientTransport | SSEClientTransport

    /**
     * Connect a client via the given transport with resource safety:
     * on failure the transport is closed; on success the caller owns it.
     */
    const connectTransport = Effect.fn("MCP.connectTransport")(function* (
      transport: Transport,
      timeout: number,
      label?: string,
    ) {
      const directory = yield* InstanceState.directory
      return yield* Effect.acquireUseRelease(
        Effect.succeed(transport),
        (t) =>
          Effect.tryPromise({
            try: () => {
              const client = createClient(directory)
              return withTimeout(client.connect(t), timeout, label).then(() => client)
            },
            catch: (e) => (e instanceof Error ? e : new Error(String(e))),
          }),
        (t, exit) => (Exit.isFailure(exit) ? Effect.tryPromise(() => t.close()).pipe(Effect.ignore) : Effect.void),
      )
    })

    const DISABLED_RESULT: CreateResult = { status: { status: "disabled" } }

    const connectRemote = Effect.fn("MCP.connectRemote")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "remote" },
      timeouts: Timeouts,
    ) {
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const url = remoteURL(mcp.url)
      if (!url) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed" as const, error: `Invalid MCP URL for "${key}"` },
        }
      }
      let authProvider: McpOAuthProvider | undefined

      if (!oauthDisabled) {
        authProvider = new McpOAuthProvider(
          key,
          mcp.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            callbackPort: oauthConfig?.callbackPort,
            redirectUri: oauthConfig?.redirectUri,
          },
          {
            onRedirect: async () => {},
          },
          auth,
        )
      }

      const transports: Array<{ name: string; transport: TransportWithAuth }> = [
        {
          name: "StreamableHTTP",
          transport: new StreamableHTTPClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
        {
          name: "SSE",
          transport: new SSEClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
      ]

      const connectTimeout = timeouts.startup
      let lastStatus: Status | undefined

      for (const { name, transport } of transports) {
        const result = yield* connectTransport(
          transport,
          connectTimeout,
          McpTimeout.serverTimeout(key, "startup", timeouts.startup).message,
        ).pipe(
          Effect.map((client) => ({ client, transportName: name })),
          Effect.catch((error) => {
            const lastError = error instanceof Error ? error : new Error(String(error))
            const isAuthError =
              error instanceof UnauthorizedError || (authProvider && lastError.message.includes("OAuth"))

            if (isAuthError) {
              if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
                lastStatus = {
                  status: "needs_client_registration" as const,
                  error: "Server does not support dynamic client registration. Please provide clientId in config.",
                }
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires a pre-registered client ID. Add clientId to your config.`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              } else {
                pendingOAuthTransports.set(key, { transport })
                lastStatus = { status: "needs_auth" as const }
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires authentication. Run: hordecode mcp auth ${key}`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              }
            }

            lastStatus = { status: "failed" as const, error: lastError.message }
            return Effect.void
          }),
        )
        if (result) return { client: result.client, status: { status: "connected" } as Status }
        // If this was an auth error, stop trying other transports
        if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
      }

      return {
        client: undefined as MCPClient | undefined,
        status: (lastStatus ?? { status: "failed", error: "Unknown error" }) as Status,
      }
    })

    const connectLocal = Effect.fn("MCP.connectLocal")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "local" },
      timeouts: Timeouts,
    ) {
      const [cmd, ...args] = mcp.command
      const baseDir = yield* InstanceState.directory
      const cwd = mcp.cwd ? path.resolve(baseDir, mcp.cwd) : baseDir
      // K6: a relative command resolves against the cwd that will run it; the resolved
      // path is the code origin and must pass before the transport spawns.
      if (!TrustGate.mayRunCommand(cwd, cmd)) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed", error: `command ${cmd} is outside every trusted root` } as Status,
        }
      }
      // MiMo cli/src/mcp/stdio-transport.ts:116-124 keeps a bounded stderr tail for failed-server diagnostics.
      const transport = new ObservingStdioTransport({
        stderr: "pipe",
        command: cmd,
        args,
        cwd,
        env: {
          ...withoutCredentials(process.env),
          ...(cmd === "opencode" ? { BUN_BE_BUN: "1" } : {}),
          ...mcp.environment,
        },
      })

      const connectTimeout = timeouts.startup
      return yield* connectTransport(
        transport,
        connectTimeout,
        McpTimeout.serverTimeout(key, "startup", timeouts.startup).message,
      ).pipe(
        Effect.map((client): { client: MCPClient | undefined; status: Status } => ({
          client,
          status: { status: "connected" },
        })),
        Effect.catch((error): Effect.Effect<{ client: MCPClient | undefined; status: Status }> => {
          const msg = error instanceof Error ? error.message : String(error)
          const detail = transport.failureDetail()
          return Effect.succeed({
            client: undefined,
            status: { status: "failed", error: detail ? `${msg} (${detail})` : msg },
          })
        }),
      )
    })

    const create = Effect.fn("MCP.create")(
      function* (key: string, mcp: ConfigMCPV1.Info, legacy?: number) {
        if (mcp.enabled === false) {
          return DISABLED_RESULT
        }

        const timeouts = timeoutsFor(mcp, legacy)
        const { client: mcpClient, status } =
          mcp.type === "remote"
            ? yield* connectRemote(key, mcp as ConfigMCPV1.Info & { type: "remote" }, timeouts)
            : yield* connectLocal(key, mcp as ConfigMCPV1.Info & { type: "local" }, timeouts)

        if (!mcpClient) {
          if (status.status !== "connected" && status.status !== "disabled") {
            yield* Effect.logWarning("server unavailable", { key, type: mcp.type, status: status.status })
            // Note unavailable server.
            yield* noteUnavailable(
              key,
              `MCP server ${key} unavailable: ${"error" in status ? status.error : status.status}`,
            )
          }
          return { status } satisfies CreateResult
        }

        return yield* Effect.gen(function* () {
          const listed = mcpClient.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(mcpClient, timeouts.catalog)
            : []
          if (!listed) {
            return yield* Effect.fail(new Error("Failed to get tools"))
          }
          return {
            mcpClient,
            status,
            defs: listed,
            instructions: mcpClient.getInstructions()?.trim(),
          } satisfies CreateResult
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.tryPromise(() => mcpClient.close()).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
          ),
          // Note failed connection and keep failed result.
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
            const error = Cause.squash(cause)
            const message = error instanceof Error ? error.message : String(error)
            return noteUnavailable(key, `MCP server ${key} unavailable: ${message}`).pipe(
              Effect.as<CreateResult>({ status: { status: "failed", error: message } }),
            )
          }),
        )
      },
      Effect.map((result): CreateResult => result),
    )

    // per-server timeout object from upstream opencode 2.2.5 packages/schema/src/mcp.ts:7-17;
    // legacy experimental.mcp_timeout maps to catalog and execution (-R 4.1).
    function timeoutsFor(configured: McpEntry | undefined, legacy?: number): Timeouts {
      const value = configured && isMcpConfigured(configured) ? configured.timeout : undefined
      return McpTimeout.resolve(value, legacy)
    }

    const descendants = Effect.fnUntraced(
      function* (pid: number) {
        if (process.platform === "win32") return [] as number[]
        const pids: number[] = []
        const queue = [pid]
        for (let index = 0; index < queue.length; index++) {
          const current = queue[index]
          const handle = yield* spawner.spawn(ChildProcess.make("pgrep", ["-P", String(current)], { stdin: "ignore" }))
          const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
          yield* handle.exitCode
          for (const tok of text.split("\n")) {
            const cpid = parseInt(tok, 10)
            if (!isNaN(cpid) && !pids.includes(cpid)) {
              pids.push(cpid)
              queue.push(cpid)
            }
          }
        }
        return pids
      },
      Effect.scoped,
      Effect.catch(() => Effect.succeed([] as number[])),
    )

    const announce = (name: string) => events.publish(StatusChanged, { server: name }).pipe(Effect.ignore)

    // A stdio server that ends closes its pipe; a remote one that dies says nothing, so it stayed "connected" until a
    // call hit it. Asking for the status asks the server too, at most every 30 s. No answer goes the way of a closed
    // connection: reconnect, then failed.
    const checkRemotes = Effect.fnUntraced(function* (s: State) {
      const now = Date.now()
      const cfg = yield* cfgSvc.get()
      const due = Object.entries(s.clients).filter(([name]) => {
        const configured = s.config[name] ?? cfg.mcp?.[name]
        if (!configured || !isMcpConfigured(configured) || configured.type !== "remote") return false
        return now - Math.max(s.checked[name] ?? 0, s.health[name]?.since ?? 0) >= REMOTE_CHECK_MS
      })
      yield* Effect.forEach(
        due,
        ([name, client]) => {
          s.checked[name] = now
          return Effect.tryPromise({
          try: () => client.ping({ timeout: REMOTE_CHECK_TIMEOUT_MS }),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) => {
            // An error the server sent (a server without ping) is an answer.
            if (error instanceof McpError && error.code !== ErrorCode.RequestTimeout && error.code !== ErrorCode.ConnectionClosed)
              return Effect.void
            if (s.clients[name] !== client) return Effect.void
            return Effect.logWarning("MCP server does not answer", { server: name }).pipe(
              Effect.andThen(Effect.tryPromise(() => client.close())),
              Effect.ignore,
            )
          }),
          Effect.forkDetach,
          // A refused connection is known at once: the first answer already shows it.
          Effect.flatMap((fiber) => Fiber.join(fiber).pipe(Effect.timeoutOption(1_000))),
        )
        },
        { concurrency: "unbounded", discard: true },
      )
    })

    function watch(s: State, name: string, client: MCPClient, bridge: EffectBridge.Shape, timeouts: Timeouts) {
      client.onclose = () => {
        if (s.clients[name] !== client) return
        delete s.clients[name]
        const dropped: Dropped = { client }
        s.dropped[name] = dropped
        const health = s.health[name]
        s.health[name] = {
          attempts: health ? McpReconnect.attemptsAfterDrop(health.attempts, Date.now() - health.since) : 0,
          since: Date.now(),
        }
        s.status[name] = { status: "failed", error: "Connection closed; reconnecting" }
        bridge.fork(
          Effect.logWarning("MCP connection closed", { server: name }).pipe(
            Effect.andThen(announce(name)),
            // Note closed connection.
            Effect.andThen(
              noticesEnabled.pipe(
                Effect.flatMap((enabled) =>
                  notice.note(`mcp:${name}:closed`, {
                    enabled,
                    message: `MCP server ${name} connection closed`,
                  }),
                ),
              ),
            ),
            Effect.andThen(reconnect(s, name, dropped)),
            Effect.ignore,
          ),
        )
      }

      client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) =>
        bridge.promise(serverLog(name, notification.params)),
      )

      if (!client.getServerCapabilities()?.tools) return
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const listed = await bridge.promise(McpCatalog.defs(client, timeouts.catalog))
        if (!listed) return
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        s.defs[name] = listed
        await bridge.promise(events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore))
      })
    }

    const connecting = KeyedMutex.makeUnsafe<string>()

    // One attempt to bring a dropped server back. Callers queue per server, so the first one connects and the others
    // get its client.
    const revive = (s: State, name: string, dropped: Dropped): Effect.Effect<MCPClient, RequestError> =>
      connecting.withLock(name)(
        Effect.gen(function* () {
          const current = s.clients[name]
          if (current) return current
          const unavailable = (message: string) =>
            new RequestError({ server: name, message: `MCP server "${name}" is not connected: ${message}` })
          const mcp = yield* getMcpConfig(name)
          if (s.dropped[name] !== dropped || s.disposed || !mcp) return yield* unavailable("it was disconnected")
          const legacy = (yield* cfgSvc.get()).experimental?.mcp_timeout
          const result = yield* create(name, { ...mcp, enabled: true }, legacy)
          if (s.dropped[name] !== dropped || s.disposed) {
            const late = result.mcpClient
            if (late) yield* Effect.tryPromise(() => late.close()).pipe(Effect.ignore)
            return yield* unavailable("it was disconnected")
          }
          if (!result.mcpClient) {
            if (result.status.status !== "failed") yield* giveUp(s, name, result.status)
            return yield* unavailable("error" in result.status ? result.status.error : result.status.status)
          }
          const changed = JSON.stringify(s.defs[name]) !== JSON.stringify(result.defs)
          yield* storeClient(s, name, result.mcpClient, result.defs!, result.instructions, timeoutsFor(mcp, legacy))
          yield* Effect.logInfo("MCP server reconnected", { server: name })
          if (changed) yield* events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore)
          return result.mcpClient
        }),
      )

    const giveUp = Effect.fnUntraced(function* (s: State, name: string, status: Status) {
      delete s.dropped[name]
      delete s.defs[name]
      delete s.instructions[name]
      s.status[name] = status
      yield* Effect.logWarning("MCP server stays disconnected", { server: name, status: status.status })
      yield* announce(name)
      yield* events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore)
    })

    const reconnect = Effect.fnUntraced(function* (s: State, name: string, dropped: Dropped) {
      let error = "Connection closed"
      while (s.dropped[name] === dropped && !s.disposed) {
        const delay = McpReconnect.DELAYS_MS[s.health[name].attempts]
        if (delay === undefined)
          return yield* giveUp(s, name, {
            status: "failed",
            error: `${error} (stopped after ${McpReconnect.DELAYS_MS.length} reconnect attempts)`,
          })
        yield* Effect.sleep(delay)
        if (s.dropped[name] !== dropped) return
        s.health[name].attempts++
        const exit = yield* Effect.exit(revive(s, name, dropped))
        if (Exit.isSuccess(exit)) return
        const cause = Cause.squash(exit.cause)
        error = cause instanceof Error ? cause.message : String(cause)
      }
    })

    // A remote server that is failed for good (down at the start, or longer than the reconnect attempts) may be up again:
    // one quiet attempt a minute, and only while somebody asks for the status or the tools. A local server is not
    // started again, its process ended for a reason.
    const retryLost = Effect.fnUntraced(function* (s: State) {
      const now = Date.now()
      const cfg = yield* cfgSvc.get()
      for (const [name, status] of Object.entries(s.status)) {
        const lost = () => s.status[name]?.status === "failed" && !s.clients[name] && !s.dropped[name] && !s.disposed
        const mcp = s.config[name] ?? cfg.mcp?.[name]
        if (status.status !== "failed" || !lost() || !mcp || !isMcpConfigured(mcp) || mcp.type !== "remote") continue
        if (now - (s.checked[name] ?? 0) < LOST_RETRY_MS) continue
        const first = s.checked[name] === undefined
        s.checked[name] = now
        // The failure at the start is seconds old; the minute counts from the first look.
        if (first) continue
        yield* connecting
          .withLock(name)(
            Effect.gen(function* () {
              if (!lost()) return
              const legacy = cfg.experimental?.mcp_timeout
              const result = yield* create(name, { ...mcp, enabled: true }, legacy)
              const client = result.mcpClient
              if (!client) return
              if (!lost()) return yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
              yield* storeClient(s, name, client, result.defs!, result.instructions, timeoutsFor(mcp, legacy))
              yield* Effect.logInfo("MCP server is back", { server: name })
              yield* events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore)
            }),
          )
          .pipe(Effect.ignore, Effect.forkDetach)
      }
    })

    // The client for a request made now. A request to a dropped server reconnects it at once instead of waiting for the
    // next background attempt.
    const liveClient = Effect.fnUntraced(function* (s: State, name: string) {
      const client = s.clients[name]
      if (client) return client
      const dropped = s.dropped[name]
      if (dropped) return yield* revive(s, name, dropped)
      const status = s.status[name]
      return yield* new RequestError({
        server: name,
        message: `MCP server "${name}" is not connected${status && "error" in status ? `: ${status.error}` : ""}`,
      })
    })

    function serverLog(name: string, params: LoggingMessageNotification["params"]) {
      const fields = { server: name, logger: params.logger, level: params.level, data: params.data }
      switch (params.level) {
        case "debug":
          return Effect.logDebug("MCP server log", fields)
        case "info":
        case "notice":
          return Effect.logInfo("MCP server log", fields)
        case "warning":
          return Effect.logWarning("MCP server log", fields)
        case "error":
        case "critical":
        case "alert":
        case "emergency":
          return Effect.logError("MCP server log", fields)
      }
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("MCP.state")(function* () {
        const cfg = yield* cfgSvc.get()
        const bridge = yield* EffectBridge.make()
        const config = cfg.mcp ?? {}
        const s: State = {
          config: {},
          status: {},
          clients: {},
          defs: {},
          instructions: {},
          denied: {},
          dropped: {},
          health: {},
          checked: {},
          ready: yield* Deferred.make<void>(),
          disposed: false,
        }

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const clients = Object.values(s.clients)
            s.disposed = true
            s.dropped = {}
            s.clients = {}
            s.defs = {}
            s.instructions = {}
            yield* Effect.forEach(
              clients,
              (client) =>
                Effect.gen(function* () {
                  const pid = client.transport instanceof ObservingStdioTransport ? client.transport.pid : null
                  if (typeof pid === "number") {
                    const pids = yield* descendants(pid)
                    for (const dpid of pids) {
                      try {
                        process.kill(dpid, "SIGTERM")
                      } catch {}
                    }
                  }
                  yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
                }),
              { concurrency: "unbounded" },
            )
            pendingOAuthTransports.clear()
          }),
        )

        for (const [key, mcp] of Object.entries(config)) {
          if (!isMcpConfigured(mcp)) continue
          // K5: the one boundary rule, per entry: a command whose source config
          // file is outside every trusted root does not connect. Decided before anything can ask for the state.
          const denied = Config.codeDeniedSources(cfg.code_origins, "mcp", key)
          if (denied.length) {
            for (const source of denied) TrustGate.warnDenied(source)
            s.status[key] = { status: "disabled" }
            s.denied[key] = true
            continue
          }
          if (mcp.enabled !== false) s.status[key] = { status: "pending" }
        }
        // In the scope of the state: a disposal stops what is still connecting, before the clients are closed above.
        yield* Effect.forEach(
          Object.entries(config),
          ([key, mcp]) =>
            Effect.gen(function* () {
              if (!isMcpConfigured(mcp)) {
                yield* Effect.logError("Ignoring MCP config entry without type", { key })
                return
              }

              if (s.denied[key]) return

              if (mcp.enabled === false) {
                s.status[key] = { status: "disabled" }
                return
              }

              const legacy = cfg.experimental?.mcp_timeout
              const result = yield* create(key, mcp, legacy)
              s.status[key] = result.status
              yield* announce(key)
              if (result.mcpClient) {
                s.clients[key] = result.mcpClient
                s.defs[key] = result.defs!
                if (result.instructions) s.instructions[key] = result.instructions
                s.health[key] = { attempts: 0, since: Date.now() }
                watch(s, key, result.mcpClient, bridge, timeoutsFor(mcp, legacy))
              }
            }),
          { concurrency: "unbounded" },
        ).pipe(Effect.ensuring(Deferred.succeed(s.ready, undefined)), Effect.forkScoped({ startImmediately: true }))

        return s
      }),
    )
    // Switching one server on or off waits for that server only, not for the others.
    const settledFor = (name: string) =>
      InstanceState.get(state).pipe(
        Effect.tap((s) => (s.status[name]?.status === "pending" ? Deferred.await(s.ready) : Effect.void)),
      )
    // Everything but a status request without waiting needs the servers' final answer.
    const settled = InstanceState.get(state).pipe(Effect.tap((s) => Deferred.await(s.ready)))

    function closeClient(s: State, name: string) {
      const client = s.clients[name]
      delete s.dropped[name]
      delete s.clients[name]
      delete s.defs[name]
      delete s.instructions[name]
      if (!client) return Effect.void
      return Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
    }

    const storeClient = Effect.fnUntraced(function* (
      s: State,
      name: string,
      client: MCPClient,
      listed: MCPToolDef[],
      instructions: string | undefined,
      timeouts: Timeouts,
    ) {
      const bridge = yield* EffectBridge.make()
      const previous = s.clients[name]
      s.status[name] = { status: "connected" }
      yield* announce(name)
      delete s.dropped[name]
      s.health[name] = { attempts: s.health[name]?.attempts ?? 0, since: Date.now() }
      s.clients[name] = client
      s.defs[name] = listed
      if (instructions) s.instructions[name] = instructions
      else delete s.instructions[name]
      watch(s, name, client, bridge, timeouts)
      // Note recovery on connect.
      yield* noteRecovered(name)
      if (previous) yield* Effect.tryPromise(() => previous.close()).pipe(Effect.ignore)
      return s.status[name]
    })

    const status = Effect.fn("MCP.status")(function* (input?: { wait?: boolean }) {
      const s = input?.wait === false ? yield* InstanceState.get(state) : yield* settled
      yield* checkRemotes(s)
      yield* retryLost(s)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const result: Record<string, Status> = {}

      for (const [key, mcp] of Object.entries(config)) {
        if (!isMcpConfigured(mcp)) continue
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      for (const key of Object.keys(s.config)) {
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      return result
    })

    const clients = Effect.fn("MCP.clients")(function* () {
      const s = yield* settled
      return { ...Object.fromEntries(Object.entries(s.dropped).map(([name, item]) => [name, item.client])), ...s.clients }
    })

    const instructions = Effect.fn("MCP.instructions")(function* () {
      const s = yield* settled
      return Object.entries(s.instructions)
        .filter(([name]) => s.status[name]?.status === "connected" || s.dropped[name])
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => ({
          name,
          instructions: item,
          tools: (s.defs[name] ?? []).map((tool) => McpCatalog.toolName(name, tool.name)),
        }))
    })

    const createAndStore = Effect.fn("MCP.createAndStore")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* settledFor(name)
      const cfg = yield* cfgSvc.get()
      const legacy = cfg.experimental?.mcp_timeout
      // The user or a config change asks for this connection: it replaces a running reconnect and starts fresh.
      delete s.dropped[name]
      delete s.health[name]
      const result = yield* create(name, mcp, legacy)

      s.status[name] = result.status
      if (!result.mcpClient) {
        yield* announce(name)
        yield* closeClient(s, name)
        delete s.clients[name]
        return result.status
      }

      return yield* storeClient(
        s,
        name,
        result.mcpClient,
        result.defs!,
        result.instructions,
        timeoutsFor(mcp, legacy),
      )
    })

    const add = Effect.fn("MCP.add")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* settledFor(name)
      s.config[name] = mcp
      yield* createAndStore(name, mcp)
      return { status: s.status }
    })

    const connect = Effect.fn("MCP.connect")(function* (name: string) {
      const mcp = yield* requireMcpConfig(name)
      yield* createAndStore(name, { ...mcp, enabled: true })
    })

    const disconnect = Effect.fn("MCP.disconnect")(function* (name: string) {
      yield* requireMcpConfig(name)
      const s = yield* settledFor(name)
      yield* closeClient(s, name)
      delete s.clients[name]
      s.status[name] = { status: "disabled" }
      yield* announce(name)
    })

    const tools = Effect.fn("MCP.tools")(function* () {
      const result: Record<string, McpTool> = {}
      const s = yield* settled
      yield* retryLost(s)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const defaultTimeout = cfg.experimental?.mcp_timeout
      const bridge = yield* EffectBridge.make()

      for (const [clientName, client] of Object.entries(yield* clients())) {
        if (s.status[clientName]?.status !== "connected" && !s.dropped[clientName]) continue
        const mcpConfig = s.config[clientName] ?? config[clientName]
        const listed = s.defs[clientName]
        if (!listed) {
          yield* Effect.logWarning("missing cached tools for connected server", { clientName })
          continue
        }
        const timeouts = timeoutsFor(mcpConfig, defaultTimeout)
        for (const def of listed) {
          result[McpCatalog.toolName(clientName, def.name)] = {
            def,
            client,
            server: clientName,
            timeouts,
            live: () => bridge.promise(liveClient(s, clientName)),
          }
        }
      }
      return result
    })

    function collectFromConnected<T extends { name: string }>(
      s: State,
      listFn: (c: Client, timeout?: number) => Promise<T[]>,
      label: string,
      key?: (item: T) => string,
      targetClientName?: string,
    ) {
      return Effect.gen(function* () {
        const cfg = yield* cfgSvc.get()
        return yield* Effect.forEach(
          Object.entries(s.clients).filter(
            ([name]) => s.status[name]?.status === "connected" && (!targetClientName || name === targetClientName),
          ),
          ([clientName, client]) =>
            McpCatalog.fetch(
              clientName,
              client,
              (c) =>
                listFn(
                  c,
                  timeoutsFor(s.config[clientName] ?? cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout).catalog,
                ),
              label,
              key,
            ).pipe(Effect.map((items) => Object.entries(items ?? {}))),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((results) => Object.fromEntries<T & { client: string }>(results.flat())))
      })
    }

    const prompts = Effect.fn("MCP.prompts")(function* (input?: { wait?: boolean }) {
      const s = input?.wait === false ? yield* InstanceState.get(state) : yield* settled
      return yield* collectFromConnected(s, McpCatalog.prompts, "prompts")
    })

    const resources = Effect.fn("MCP.resources")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* settled,
        McpCatalog.resources,
        "resources",
        (resource) => resource.uri,
        clientName,
      )
    })

    const resourceTemplates = Effect.fn("MCP.resourceTemplates")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* settled,
        McpCatalog.resourceTemplates,
        "resource templates",
        (template) => template.uriTemplate,
        clientName,
      )
    })

    const withClient = Effect.fnUntraced(function* <A>(
      clientName: string,
      fn: (client: MCPClient, timeouts: Timeouts) => Promise<A>,
      label: string,
      meta?: Record<string, unknown>,
    ) {
      const s = yield* settled
      const client = yield* liveClient(s, clientName).pipe(
        Effect.tapError(() => Effect.logWarning(`client not found for ${label}`, { clientName })),
      )
      const cfg = yield* cfgSvc.get()
      return yield* Effect.tryPromise({
        try: () =>
          fn(client, timeoutsFor(s.config[clientName] ?? cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout)),
        catch: (error) =>
          new RequestError({ server: clientName, message: error instanceof Error ? error.message : String(error) }),
      }).pipe(
        Effect.tapError((error) => Effect.logError(`failed to ${label}`, { clientName, ...meta, error: error.message })),
      )
    })

    const getPrompt = Effect.fn("MCP.getPrompt")(function* (
      clientName: string,
      name: string,
      args?: Record<string, string>,
    ) {
      return yield* withClient(
        clientName,
        (client, timeouts) => client.getPrompt({ name, arguments: args }, { timeout: timeouts.execution }),
        "getPrompt",
        { promptName: name },
      )
    })

    const readResource = Effect.fn("MCP.readResource")(function* (clientName: string, resourceUri: string) {
      return yield* withClient(
        clientName,
        (client, timeouts) => client.readResource({ uri: resourceUri }, { timeout: timeouts.execution }),
        "readResource",
        { resourceUri },
      )
    })

    const getMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const s = yield* InstanceState.get(state)
      // K5: the connect/enable and auth entrances resolve the name here. A name the
      // state builder refused stays refused even though the static config still has
      // it; otherwise the fallback below would hand the project command to create().
      if (s.denied[mcpName]) return undefined
      if (s.config[mcpName]) return s.config[mcpName]

      const cfg = yield* cfgSvc.get()
      const mcpConfig = cfg.mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig)) return undefined
      return mcpConfig
    })

    const requireMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return yield* new NotFoundError({ name: mcpName })
      return mcpConfig
    })

    const startAuth = Effect.fn("MCP.startAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      if (mcpConfig.type !== "remote") throw new Error(`MCP server ${mcpName} is not a remote server`)
      if (mcpConfig.oauth === false) throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
      const url = remoteURL(mcpConfig.url)
      if (!url) throw new Error(`Invalid MCP URL for "${mcpName}"`)

      // OAuth config is optional - if not provided, we'll use auto-discovery
      const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined

      // Resolve effective redirect URI: explicit redirectUri > callbackPort shorthand > default
      const effectiveRedirectUri =
        oauthConfig?.redirectUri ??
        (oauthConfig?.callbackPort ? `http://127.0.0.1:${oauthConfig.callbackPort}${OAUTH_CALLBACK_PATH}` : undefined)

      // Start the callback server with custom redirectUri if configured
      yield* Effect.promise(() => McpOAuthCallback.ensureRunning(effectiveRedirectUri))

      const oauthState = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
      yield* auth.updateOAuthState(mcpName, oauthState)
      let capturedUrl: URL | undefined
      const authProvider = new McpOAuthPendingProvider(
        mcpName,
        mcpConfig.url,
        {
          clientId: oauthConfig?.clientId,
          clientSecret: oauthConfig?.clientSecret,
          scope: oauthConfig?.scope,
          redirectUri: effectiveRedirectUri,
        },
        {
          onRedirect: async (url) => {
            capturedUrl = url
          },
        },
        auth,
      )

      const transport = new StreamableHTTPClientTransport(url, {
        authProvider,
        requestInit: mcpConfig.headers ? { headers: mcpConfig.headers } : undefined,
      })
      const directory = yield* InstanceState.directory
      const cfg = yield* cfgSvc.get()
      // Bounds the OAuth connect wait with the startup limit (-R 4.3).
      const timeouts = timeoutsFor(mcpConfig, cfg.experimental?.mcp_timeout)

      return yield* Effect.tryPromise({
        try: () => {
          const client = createClient(directory)
          return withTimeout(
            client.connect(transport),
            timeouts.startup,
            McpTimeout.serverTimeout(mcpName, "startup", timeouts.startup).message,
          ).then(async () => {
            await authProvider.commit()
            return { authorizationUrl: "", oauthState, client } satisfies AuthResult
          })
        },
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) => {
          if (error instanceof UnauthorizedError && capturedUrl) {
            pendingOAuthTransports.set(mcpName, { transport, provider: authProvider })
            return Effect.succeed({ authorizationUrl: capturedUrl.toString(), oauthState } satisfies AuthResult)
          }
          return Effect.tryPromise(() => transport.close()).pipe(Effect.ignore, Effect.andThen(Effect.die(error)))
        }),
      )
    })

    const authenticate = Effect.fn("MCP.authenticate")(function* (
      mcpName: string,
      onAuthorization?: (authorizationUrl: string) => void,
    ) {
      const result = yield* startAuth(mcpName)
      if (!result.authorizationUrl) {
        const client = "client" in result ? result.client : undefined
        const mcpConfig = yield* requireMcpConfig(mcpName).pipe(
          Effect.tapError(() => Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)),
        )

        const cfg = yield* cfgSvc.get()
        const timeouts = timeoutsFor(mcpConfig, cfg.experimental?.mcp_timeout)
        const listed = client
          ? client.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(client, timeouts.catalog)
            : []
          : undefined
        if (!client || !listed) {
          yield* Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)
          return { status: "failed", error: "Failed to get tools" } satisfies Status
        }

        const s = yield* settled
        yield* auth.clearOAuthState(mcpName)
        return yield* storeClient(s, mcpName, client, listed, client.getInstructions()?.trim(), timeouts)
      }

      const callbackPromise = McpOAuthCallback.waitForCallback(result.oauthState, mcpName)
      onAuthorization?.(result.authorizationUrl)

      yield* browser.open(result.authorizationUrl).pipe(
        Effect.catch(() => {
          return events.publish(BrowserOpenFailed, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
        }),
      )

      const code = yield* Effect.promise(() => callbackPromise)

      const storedState = yield* auth.getOAuthState(mcpName)
      if (storedState !== result.oauthState) {
        yield* auth.clearOAuthState(mcpName)
        throw new Error("OAuth state mismatch - potential CSRF attack")
      }
      yield* auth.clearOAuthState(mcpName)
      return yield* finishAuth(mcpName, code)
    })

    const finishAuth = Effect.fn("MCP.finishAuth")(function* (mcpName: string, authorizationCode: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      const cfg = yield* cfgSvc.get()
      // Bounds the finishAuth token exchange with the startup limit (-R 4.3).
      const timeouts = timeoutsFor(mcpConfig, cfg.experimental?.mcp_timeout)
      const pending = pendingOAuthTransports.get(mcpName)
      if (!pending) throw new Error(`No pending OAuth flow for MCP server: ${mcpName}`)

      const error = yield* Effect.tryPromise({
        try: () =>
          withTimeout(
            pending.transport.finishAuth(authorizationCode),
            timeouts.startup,
            McpTimeout.serverTimeout(mcpName, "startup", timeouts.startup).message,
          ),
        catch: (error) => error,
      }).pipe(
        Effect.match({
          onFailure: (error) => (error instanceof Error ? error.message : String(error)),
          onSuccess: () => undefined,
        }),
      )

      if (error) {
        pendingOAuthTransports.delete(mcpName)
        yield* Effect.tryPromise(() => pending.transport.close()).pipe(Effect.ignore)
        return { status: "failed", error: `OAuth completion failed: ${error}` } satisfies Status
      }

      yield* Effect.promise(() => pending.provider?.commit() ?? Promise.resolve())
      yield* auth.clearCodeVerifier(mcpName)
      pendingOAuthTransports.delete(mcpName)

      return yield* createAndStore(mcpName, { ...mcpConfig, enabled: true })
    })

    const removeAuth = Effect.fn("MCP.removeAuth")(function* (mcpName: string) {
      yield* auth.remove(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      pendingOAuthTransports.delete(mcpName)
    })

    const supportsOAuth = Effect.fn("MCP.supportsOAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      return mcpConfig.type === "remote" && mcpConfig.oauth !== false
    })

    const hasStoredTokens = Effect.fn("MCP.hasStoredTokens")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      return !!entry?.tokens
    })

    const getAuthStatus = Effect.fn("MCP.getAuthStatus")(function* (mcpName: string) {
      const runtimeConfig = (yield* InstanceState.has(state))
        ? (yield* InstanceState.get(state)).config[mcpName]
        : undefined
      const mcpConfig = runtimeConfig ?? (yield* cfgSvc.get()).mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig) || mcpConfig.type !== "remote") return "not_authenticated"
      const entry = yield* auth.getForUrl(mcpName, mcpConfig.url)
      if (!entry?.tokens) return "not_authenticated"
      if (entry.tokens.expiresAt && entry.tokens.expiresAt < Date.now() / 1000) return "expired"
      return "authenticated"
    })

    return Service.of({
      status,
      clients,
      instructions,
      tools,
      prompts,
      resources,
      resourceTemplates,
      add,
      connect,
      disconnect,
      getPrompt,
      readResource,
      startAuth,
      authenticate,
      finishAuth,
      removeAuth,
      supportsOAuth,
      hasStoredTokens,
      getAuthStatus,
    })
  }),
)

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  // NoticeNode dependency.
  deps: [CrossSpawnSpawner.node, McpAuth.node, EventV2Bridge.node, Config.node, McpBrowser.node, NoticeNode],
})

export namespace Test {
  export function withPrompts(
    prompts: Record<string, { description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }>,
  ): Layer.Layer<Service> {
    const result: Record<string, { name: string; description: string; arguments: Array<{ name: string; description?: string; required?: boolean }>; client: string }> = {}
    for (const [name, p] of Object.entries(prompts)) {
      result[name] = { name, description: p.description ?? "", arguments: p.arguments ?? [], client: "test-mcp" }
    }
    return Layer.succeed(
      Service,
      Service.of({
        prompts: () => Effect.succeed(result),
        status: () => Effect.die("MCP.Test.withPrompts: status not implemented"),
        clients: () => Effect.die("MCP.Test.withPrompts: clients not implemented"),
        instructions: () => Effect.die("MCP.Test.withPrompts: instructions not implemented"),
        tools: () => Effect.die("MCP.Test.withPrompts: tools not implemented"),
        resources: () => Effect.die("MCP.Test.withPrompts: resources not implemented"),
        resourceTemplates: () => Effect.die("MCP.Test.withPrompts: resourceTemplates not implemented"),
        add: () => Effect.die("MCP.Test.withPrompts: add not implemented"),
        connect: () => Effect.die("MCP.Test.withPrompts: connect not implemented"),
        disconnect: () => Effect.die("MCP.Test.withPrompts: disconnect not implemented"),
        getPrompt: () => Effect.die("MCP.Test.withPrompts: getPrompt not implemented"),
        readResource: () => Effect.die("MCP.Test.withPrompts: readResource not implemented"),
        startAuth: () => Effect.die("MCP.Test.withPrompts: startAuth not implemented"),
        authenticate: () => Effect.die("MCP.Test.withPrompts: authenticate not implemented"),
        finishAuth: () => Effect.die("MCP.Test.withPrompts: finishAuth not implemented"),
        removeAuth: () => Effect.die("MCP.Test.withPrompts: removeAuth not implemented"),
        supportsOAuth: () => Effect.die("MCP.Test.withPrompts: supportsOAuth not implemented"),
        hasStoredTokens: () => Effect.die("MCP.Test.withPrompts: hasStoredTokens not implemented"),
        getAuthStatus: () => Effect.die("MCP.Test.withPrompts: getAuthStatus not implemented"),
      }),
    )
  }
}

export * as MCP from "."
