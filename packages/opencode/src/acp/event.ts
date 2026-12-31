import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type {
  Event,
  EventMessagePartDelta,
  EventMessagePartUpdated,
  OpencodeClient,
  Part,
  SessionMessageResponse,
  ToolPart,
} from "@opencode-ai/sdk/v2"
import { Effect } from "effect"
import { Log } from "@opencode-ai/core/util"
import { ACPSession } from "./session"
import { ACPPermission } from "./permission"
import { ACPSubagent } from "./subagent"
import { partsToContentChunks, type ReplayPart } from "./content"
import {
  duplicateRunningToolUpdate,
  errorToolUpdate,
  pendingToolCall,
  runningToolUpdate,
  shellOutputSnapshot,
  completedToolUpdate,
} from "./tool"

type Connection = Pick<AgentSideConnection, "sessionUpdate"> &
  Partial<Pick<AgentSideConnection, "requestPermission" | "writeTextFile">>
type GlobalEventEnvelope = {
  payload?: Event
}
type GlobalEventStream = {
  stream: AsyncIterable<GlobalEventEnvelope>
}
type ConnectionWaiter = {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
export type SubscriptionTiming = {
  reconnectDelayMs?: number
  maxAttempts?: number
  connectTimeoutMs?: number
}

const RECONNECT_DELAY_MS = 1000
const MAX_ATTEMPTS = 30
const CONNECT_TIMEOUT_MS = 10_000
const log = Log.create({ service: "acp.event" })

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function start(input: { sdk: OpencodeClient; connection: Connection; session: ACPSession.Interface }) {
  const subscription = new Subscription(input)
  subscription.start()
  return subscription
}

export class Subscription {
  private readonly abort = new AbortController()
  private readonly shellSnapshots = new Map<string, string>()
  private readonly toolStarts = new Set<string>()
  private readonly connectionWaiters = new Set<ConnectionWaiter>()
  private readonly idleWaiters = new Map<string, Set<ReturnType<typeof signal>>>()
  private readonly permission: ACPPermission.Handler
  private readonly subagents: ACPSubagent.Resolver
  private readonly reconnectDelayMs: number
  private readonly maxAttempts: number
  private readonly connectTimeoutMs: number
  private connected = false
  private started = false
  private attempts = 0
  private terminalError?: Error

  constructor(
    private readonly input: {
      sdk: OpencodeClient
      connection: Connection
      session: ACPSession.Interface
    },
    timing: SubscriptionTiming = {},
  ) {
    this.reconnectDelayMs = timing.reconnectDelayMs ?? RECONNECT_DELAY_MS
    this.maxAttempts = timing.maxAttempts ?? MAX_ATTEMPTS
    this.connectTimeoutMs = timing.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
    this.subagents = new ACPSubagent.Resolver(input)
    this.permission = new ACPPermission.Handler({ ...input, subagents: this.subagents })
  }

  start() {
    if (this.started) return
    this.started = true
    this.run().catch((error) => {
      if (this.abort.signal.aborted) return
      log.error("acp event subscription failed", { error: errorMessage(error) })
    })
  }

  stop() {
    this.abort.abort()
    this.disconnected()
    for (const waiter of this.connectionWaiters) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    this.connectionWaiters.clear()
  }

  async runUntilIdle<A>(sessionId: string, request: () => Promise<A>) {
    await this.waitUntilConnected()
    const waiter = signal()
    const waiters = this.idleWaiters.get(sessionId) ?? new Set()
    waiters.add(waiter)
    this.idleWaiters.set(sessionId, waiters)

    try {
      // Idle is queued after the turn's events, and this subscription awaits each update in order.
      void waiter.promise.catch(() => {})
      const response = await request()
      await waiter.promise
      return response
    } finally {
      waiters.delete(waiter)
      if (waiters.size === 0) this.idleWaiters.delete(sessionId)
    }
  }

  async handle(event: Event) {
    // fork: ACP registers only root sessions; track the parent_id chain so a
    // subagent's permission ask can be routed to the ACP session (opencode 1.19.6
    // packages/opencode/src/acp/permission.ts:53 filters by the exact session id).
    this.subagents.observe(event)
    switch (event.type) {
      case "session.status":
        if (event.properties.status.type === "idle") this.idle(event.properties.sessionID)
        return
      case "permission.asked":
        this.permission.handle(event)
        return
      case "message.part.updated":
        return this.handlePartUpdated(event)
      case "message.part.delta":
        return this.handlePartDelta(event)
    }
  }

  async replayMessage(message: SessionMessageResponse) {
    if (message.info.role !== "assistant" && message.info.role !== "user") return

    const cwd = message.info.role === "assistant" ? message.info.path?.cwd : undefined
    for (const part of message.parts) {
      await this.recordFetchedPart(message.info.sessionID, message, part)
      if (part.type === "tool") {
        await this.handleToolPart(message.info.sessionID, part, cwd ?? process.cwd())
        continue
      }
      await this.replayContentPart(message, part)
    }
  }

  private async replayContentPart(message: SessionMessageResponse, part: Part) {
    if (part.type !== "text" && part.type !== "file" && part.type !== "reasoning") return

    const sessionUpdate =
      part.type === "reasoning"
        ? "agent_thought_chunk"
        : message.info.role === "user"
          ? "user_message_chunk"
          : "agent_message_chunk"

    for (const chunk of partsToContentChunks([part as ReplayPart])) {
      await this.input.connection.sessionUpdate({
        sessionId: message.info.sessionID,
        update: {
          sessionUpdate,
          messageId: part.type === "reasoning" ? part.id : message.info.id,
          ...chunk,
        },
      })
    }
  }

  // fork: bound reconnect attempts and connection waits; opencode 1.19.6
  // packages/opencode/src/acp/event.ts:151-179 retries forever and swallows errors.
  private async run() {
    while (!this.abort.signal.aborted) {
      let failure: unknown
      try {
        await this.consume()
      } catch (error) {
        failure = error
      }
      if (this.abort.signal.aborted) return
      this.disconnected()
      this.attempts += 1
      if (failure === undefined) {
        log.warn("acp event stream ended", { attempt: this.attempts, maxAttempts: this.maxAttempts })
      } else {
        log.warn("acp event stream failed", {
          attempt: this.attempts,
          maxAttempts: this.maxAttempts,
          error: errorMessage(failure),
        })
      }
      if (this.attempts >= this.maxAttempts) {
        const error = new Error(`ACP event stream unavailable after ${this.maxAttempts} attempts`)
        this.terminalError = error
        log.error("acp event stream stopped", { error: error.message })
        for (const waiter of this.connectionWaiters) {
          clearTimeout(waiter.timer)
          waiter.reject(error)
        }
        this.connectionWaiters.clear()
        return
      }
      if (!this.abort.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, this.reconnectDelayMs))
      }
    }
  }

  private async consume() {
    const events = (await this.input.sdk.global.event({
      signal: this.abort.signal,
    })) as GlobalEventStream
    this.connected = true
    for (const waiter of this.connectionWaiters) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    this.connectionWaiters.clear()

    for await (const event of events.stream) {
      if (this.abort.signal.aborted) return
      if (!event.payload) continue
      this.attempts = 0
      await this.handle(event.payload).catch((error) => {
        log.warn("acp event handling failed", { error: errorMessage(error) })
      })
    }
  }

  private async waitUntilConnected() {
    while (!this.connected) {
      if (this.abort.signal.aborted) throw new Error("ACP event subscription stopped")
      if (this.terminalError) throw this.terminalError
      await new Promise<void>((resolve, reject) => {
        const waiter: ConnectionWaiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            this.connectionWaiters.delete(waiter)
            const error = new Error(`ACP event connection timed out after ${this.connectTimeoutMs}ms`)
            log.warn("acp event connection timed out", { timeoutMs: this.connectTimeoutMs })
            reject(error)
          }, this.connectTimeoutMs),
        }
        this.connectionWaiters.add(waiter)
      })
    }
  }

  private disconnected() {
    if (!this.connected) return
    this.connected = false
    const error = new Error("ACP event stream disconnected")
    for (const waiters of this.idleWaiters.values()) {
      for (const waiter of waiters) waiter.reject(error)
    }
    this.idleWaiters.clear()
  }

  private idle(sessionId: string) {
    const waiters = this.idleWaiters.get(sessionId)
    if (!waiters) return
    this.idleWaiters.delete(sessionId)
    for (const waiter of waiters) waiter.resolve()
  }

  private async handlePartUpdated(event: EventMessagePartUpdated) {
    const part = event.properties.part
    const sessionId = part.sessionID || event.properties.sessionID
    const owner = await this.route(sessionId)
    if (!owner) return

    await Effect.runPromise(
      this.input.session.recordPartMetadata({
        sessionId: owner.session.id,
        messageId: part.messageID,
        partId: part.id,
        partType: part.type,
        role: part.type === "reasoning" ? "assistant" : undefined,
        ignored: part.type === "text" ? part.ignored : undefined,
        toolCallId: part.type === "tool" ? part.callID : undefined,
        metadata: "metadata" in part ? part.metadata : undefined,
      }),
    )
    if (part.type === "tool") {
      await this.handleToolPart(owner.session.id, part, owner.directory)
    }
  }

  private async handlePartDelta(event: EventMessagePartDelta) {
    const props = event.properties
    const owner = await this.route(props.sessionID)
    if (!owner) return

    const known = await Effect.runPromise(
      this.input.session.tryGetPartMetadata({
        sessionId: owner.session.id,
        messageId: props.messageID,
        partId: props.partID,
      }),
    )
    const metadata =
      known?.role && known.partType
        ? known
        : await this.fetchPartMetadata(props.sessionID, owner.directory, props.messageID, props.partID, owner.session.id)
    if (metadata?.role !== "assistant") return
    if (metadata.partType === "text" && props.field === "text" && metadata.ignored !== true) {
      await this.input.connection.sessionUpdate({
        sessionId: owner.session.id,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: props.messageID,
          content: {
            type: "text",
            text: props.delta,
          },
        },
      })
      return
    }

    if (metadata.partType === "reasoning" && props.field === "text") {
      await this.input.connection.sessionUpdate({
        sessionId: owner.session.id,
        update: {
          sessionUpdate: "agent_thought_chunk",
          messageId: props.partID,
          content: {
            type: "text",
            text: props.delta,
          },
        },
      })
    }
  }

  // ACP registers only root sessions. A part event from a subagent is routed
  // to the ACP root that owns its parent_id chain, the same bounding the
  // permission handler uses.
  private async route(sessionId: string) {
    const session = await Effect.runPromise(this.input.session.tryGet(sessionId))
    if (session) return { session, directory: session.cwd }
    return await this.subagents.resolve(sessionId)
  }

  private async fetchPartMetadata(
    sessionId: string,
    cwd: string,
    messageId: string,
    partId: string,
    ownerSessionId: string,
  ) {
    const message = await this.input.sdk.session
      .message(
        {
          sessionID: sessionId,
          messageID: messageId,
          directory: cwd,
        },
        { throwOnError: true },
      )
      .then((response) => response.data)
      .catch(() => undefined)
    if (!message) return

    const part = message.parts.find((item) => item.id === partId)
    if (!part) return
    return await this.recordFetchedPart(ownerSessionId, message, part)
  }

  private async recordFetchedPart(sessionId: string, message: SessionMessageResponse, part: Part) {
    return await Effect.runPromise(
      this.input.session.recordPartMetadata({
        sessionId,
        messageId: part.messageID,
        partId: part.id,
        partType: part.type,
        role: message.info.role,
        ignored: part.type === "text" ? part.ignored : undefined,
        toolCallId: part.type === "tool" ? part.callID : undefined,
        metadata: "metadata" in part ? part.metadata : undefined,
      }),
    )
  }

  private async handleToolPart(sessionId: string, part: ToolPart, cwd: string) {
    await this.toolStart(sessionId, part, cwd)

    switch (part.state.status) {
      case "pending":
        this.shellSnapshots.delete(part.callID)
        return

      case "running":
        await this.runningTool(sessionId, part, cwd)
        return

      case "completed":
        this.clearTool(part.callID)
        await this.input.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            ...completedToolUpdate({
              toolCallId: part.callID,
              toolName: part.tool,
              state: part.state,
              cwd,
            }),
          },
        })
        return

      case "error":
        this.clearTool(part.callID)
        await this.input.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            ...errorToolUpdate({
              toolCallId: part.callID,
              toolName: part.tool,
              state: part.state,
              cwd,
            }),
          },
        })
        return
    }
  }

  private async runningTool(sessionId: string, part: ToolPart, cwd: string) {
    if (part.state.status !== "running") return

    const output = part.tool === "bash" ? shellOutputSnapshot(part.state) : undefined
    if (output !== undefined) {
      if (this.shellSnapshots.get(part.callID) === output) {
        await this.input.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            ...duplicateRunningToolUpdate({
              toolCallId: part.callID,
              toolName: part.tool,
              state: part.state,
              cwd,
            }),
          },
        })
        return
      }
      this.shellSnapshots.set(part.callID, output)
    }

    await this.input.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        ...runningToolUpdate({
          toolCallId: part.callID,
          toolName: part.tool,
          state: part.state,
          output,
          cwd,
        }),
      },
    })
  }

  private async toolStart(sessionId: string, part: ToolPart, cwd: string) {
    if (this.toolStarts.has(part.callID)) return
    this.toolStarts.add(part.callID)
    await this.input.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        ...pendingToolCall({
          toolCallId: part.callID,
          toolName: part.tool,
          state: part.state,
          cwd,
        }),
      },
    })
  }

  private clearTool(toolCallId: string) {
    this.toolStarts.delete(toolCallId)
    this.shellSnapshots.delete(toolCallId)
  }
}

function signal() {
  const state: {
    resolve: () => void
    reject: (reason?: unknown) => void
  } = {
    resolve: () => {},
    reject: () => {},
  }
  const promise = new Promise<void>((resolve, reject) => {
    state.resolve = resolve
    state.reject = reject
  })
  return {
    promise,
    resolve: () => state.resolve(),
    reject: (reason?: unknown) => state.reject(reason),
  }
}

export * as ACPEvent from "./event"
