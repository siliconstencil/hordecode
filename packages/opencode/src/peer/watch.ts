import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { and, eq, gt, inArray, or, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/storage"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import { InboxTable } from "@opencode-ai/inbox/inbox.sql"
import { GlobalBus } from "@/bus/global"
import { InstanceState } from "@/effect/instance-state"
import { Permission } from "@/permission"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionRunState } from "@/session/run-state"
import { PeerExchange } from "./exchange"
import { PeerIdentity } from "./identity"
import { PeerMessage } from "./message"
import { PeerPresence } from "./presence"
import { PeerRelay } from "./relay"
import { realDirectory } from "./policy"
import { PeerExchangeTable, PeerInstanceTable, PeerMessageTable } from "./sql"
import type { PeerAskRow, PeerExchangeRow } from "./sql"

// Hordecode-own (peer visibility): one loop per project instance over the shared exchange table. It shows notes
// another process wrote, asks this instance's user about messages that need approval, releases or refuses held
// peer messages and closes the audit record of delivered ones. One indexed query per tick while idle.
export const TICK_MS = 1_000

export interface Interface {
  readonly init: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/PeerWatch") {}

// How long a finished row is still read, so its last note reaches this process's clients.
const SETTLED_MS = 60_000
// A sender whose instance has not reported for this long, or whose process is gone, is not coming back.
const DEAD_MS = 90_000

function alive(instanceID: string) {
  const row = Database.use((db) =>
    db.select().from(PeerInstanceTable).where(eq(PeerInstanceTable.id, instanceID)).get(),
  )
  if (!row) return true
  try {
    process.kill(row.pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false
  }
  return row.state !== "stopped" && Date.now() - row.heartbeat_at < DEAD_MS
}

// How long a stop request is repeated on a `session send` turn before it is recorded as unconfirmed.
const STOP_MS = 15_000

// Rows aimed at this directory, plus the rows this process runs turns for.
function rowsFor(directory: string, since: number): PeerExchangeRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(PeerExchangeTable)
      .where(
        and(
          or(
            eq(PeerExchangeTable.to_directory, directory),
            eq(PeerExchangeTable.from_instance_id, PeerIdentity.id),
          ),
          gt(PeerExchangeTable.created_at, since),
          or(
            inArray(PeerExchangeTable.state, ["pending", "running", "delivered"]),
            gt(PeerExchangeTable.finished_at, Date.now() - SETTLED_MS),
          ),
        ),
      )
      .all(),
  )
}

function partEvent(row: PeerExchangeRow) {
  const found = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, row.part_id as never)).get())
  if (!found) return undefined
  return { ...(found.data as object), id: found.id, messageID: found.message_id, sessionID: found.session_id }
}

// What the receiver did with a delivered message, read from its transcript.
export function outcome(sessionID: string, messageID: string) {
  const answers = Database.use((db) =>
    db
      .select({ id: MessageTable.id, data: MessageTable.data })
      .from(MessageTable)
      .where(
        sql`${MessageTable.session_id} = ${sessionID} AND json_extract(${MessageTable.data}, '$.parentID') = ${messageID}`,
      )
      .orderBy(MessageTable.time_created, MessageTable.id)
      .all(),
  )
  const last = answers.at(-1)?.data as { time?: { completed?: number }; finish?: string; error?: unknown } | undefined
  if (!last) return undefined
  const done = !!last.error || (!!last.time?.completed && last.finish !== "tool-calls" && last.finish !== "unknown")
  if (!done) return undefined
  const parts = Database.use((db) =>
    db
      .select({ data: PartTable.data })
      .from(PartTable)
      .where(inArray(PartTable.message_id, answers.map((answer) => answer.id)))
      .all(),
  ).map((part) => part.data as { type?: string; tool?: string; text?: string; ignored?: boolean })
  return {
    tools: parts.filter((part) => part.type === "tool").map((part) => part.tool ?? "?"),
    replyLength: parts
      .filter((part) => part.type === "text" && !part.ignored)
      .reduce((sum, part) => sum + (part.text?.length ?? 0), 0),
    failed: !!last.error,
    aborted: (last.error as { name?: string } | undefined)?.name === "MessageAbortedError",
  }
}

// The message a delivered row started and its answers, for a process that did not run them. Publish only.
function turnEvents(row: PeerExchangeRow, messageID: string) {
  const messages = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(
        sql`${MessageTable.session_id} = ${row.to_session_id} AND (${MessageTable.id} = ${messageID} OR json_extract(${MessageTable.data}, '$.parentID') = ${messageID})`,
      )
      .orderBy(MessageTable.time_created, MessageTable.id)
      .all(),
  )
  if (messages.length === 0) return []
  const parts = Database.use((db) =>
    db
      .select()
      .from(PartTable)
      .where(inArray(PartTable.message_id, messages.map((message) => message.id)))
      .orderBy(PartTable.message_id, PartTable.id)
      .all(),
  )
  return [
    ...messages.map((message) => ({
      type: "message.updated",
      properties: {
        sessionID: row.to_session_id,
        info: { ...(message.data as object), id: message.id, sessionID: message.session_id },
      },
    })),
    ...parts.map((part) => {
      const data = part.data as { metadata?: Record<string, unknown> }
      return {
        type: "message.part.updated",
        properties: {
          sessionID: row.to_session_id,
          time: Date.now(),
          part: {
            ...data,
            ...(data.metadata?.peer ? { metadata: { ...data.metadata, peer_state: row.state } } : {}),
            id: part.id,
            messageID: part.message_id,
            sessionID: part.session_id,
          },
        },
      }
    }),
  ]
}

// The process that runs a delivered turn: the sender for `session send`, the receiving instance for peer_send.
function runsElsewhere(row: PeerExchangeRow) {
  if (row.lane === "send") return row.from_instance_id !== PeerIdentity.id
  if (row.lane !== "peer" || !row.ref_id) return false
  const receiver = Database.use((db) =>
    db
      .select({ id: PeerMessageTable.receiver_instance_id })
      .from(PeerMessageTable)
      .where(eq(PeerMessageTable.id, row.ref_id!))
      .get(),
  )?.id
  return !!receiver && receiver !== PeerIdentity.id
}

function deliveredMessageID(row: PeerExchangeRow) {
  if (row.lane === "peer") return `msg_peer_${row.ref_id}`
  return Database.use((db) =>
    db
      .select({ id: InboxTable.delivery_message_id })
      .from(InboxTable)
      .where(eq(InboxTable.id, row.ref_id as never))
      .get(),
  )?.id
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    const messages = yield* PeerMessage.Service
    const events = yield* EventV2Bridge.Service
    const runState = yield* SessionRunState.Service

    const state = yield* InstanceState.make(
      Effect.fn("PeerWatch.state")(function* (ctx) {
        const directory = realDirectory(ctx.directory)
        const started = Date.now()
        const shown = new Map<string, number>()
        const prompts = new Map<string, AbortController>()
        const askPrompts = new Map<string, AbortController>()
        const stopping = new Map<string, number>()
        const turns = new Map<string, string>()

        // Only an explicit reply is an answer: closing this process also fails its pending asks.
        const replied = new Set<string>()
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === PermissionV1.Event.Replied.type)
              replied.add((event.data as { requestID: string }).requestID)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        const prompt = (row: PeerExchangeRow, signal: AbortSignal, requestID = PermissionV1.ID.ascending()) =>
          permission
            .ask({
              id: requestID,
              sessionID: row.to_session_id as never,
              permission: "peer_inbound",
              patterns: [row.from_session_id ?? row.from_instance_id],
              always: [],
              ruleset: [],
              metadata: {
                from: row.from_session_id ?? row.from_instance_id,
                fromName: row.from_name ?? "",
                lane: row.lane,
                preview: row.preview ?? "",
              },
            }, signal)
            .pipe(
              Effect.matchEffect({
                onFailure: () => (replied.has(requestID) ? PeerExchange.decide(row.id, false) : Effect.void),
                onSuccess: () => PeerExchange.decide(row.id, true),
              }),
            )

        // A relayed ask of a detached turn, shown to this process's user as its own human-only permission.
        const relay = (row: PeerExchangeRow, ask: PeerAskRow, signal: AbortSignal) => {
          const requestID = PermissionV1.ID.ascending()
          return permission
            .ask(
              {
                id: requestID,
                sessionID: row.to_session_id as never,
                permission: "peer_inbound",
                patterns: [row.from_session_id ?? row.from_instance_id],
                always: [],
                ruleset: [],
                metadata: {
                  from: row.from_session_id ?? row.from_instance_id,
                  fromName: row.from_name ?? "",
                  lane: row.lane,
                  tool: ask.permission,
                  patterns: JSON.parse(ask.patterns) as string[],
                  detail: JSON.parse(ask.metadata) as unknown,
                },
              },
              signal,
            )
            .pipe(
              Effect.matchEffect({
                onFailure: () => (replied.has(requestID) ? PeerRelay.settle(ask.id, "refused") : Effect.void),
                onSuccess: () => PeerRelay.settle(ask.id, "allowed"),
              }),
            )
        }

        const publish = (event: { type: string; properties: object }, id: string) =>
          GlobalBus.emit("event", {
            directory: ctx.directory,
            project: ctx.project.id,
            payload: { id, ...event },
          })

        // An approved or refused peer_send row is still held: release it to the drain, or refuse it.
        const settleHeld = Effect.fnUntraced(function* (row: PeerExchangeRow) {
          // Read-then-write on the legacy client: wait for an open Effect-client transaction first.
          yield* waitWriterIdle("peer.settleHeld")
          const held = Database.use((db) =>
            db
              .select()
              .from(PeerMessageTable)
              .where(and(eq(PeerMessageTable.id, row.ref_id!), eq(PeerMessageTable.state, "held")))
              .get(),
          )
          if (!held || held.receiver_instance_id !== PeerIdentity.id) return
          const approved = row.state === "running"
          Database.use((db) =>
            db
              .update(PeerMessageTable)
              .set({ state: approved ? "queued" : "refused" })
              .where(eq(PeerMessageTable.id, held.id))
              .run(),
          )
          if (!approved) return
          const delivered = yield* messages.drain({
            instanceId: PeerIdentity.id,
            sessionId: row.to_session_id,
            agentID: "main",
          })
          const loop = sessionPromptRef.current
          if (delivered.delivered > 0 && loop)
            yield* loop
              .loop({ sessionID: row.to_session_id as never, agentID: "main" })
              .pipe(Effect.catchCause(() => Effect.void), Effect.forkDetach)
        })

        const tick = Effect.gen(function* () {
          const now = Date.now()
          const rows = rowsFor(directory, started - PeerExchange.APPROVAL_MS)
          for (const row of rows) {
            const here = row.to_directory === directory
            if (row.state === "pending" && now - row.created_at > PeerExchange.APPROVAL_MS)
              yield* PeerExchange.decide(row.id, false)
            if (row.lane !== "peer" && (row.state === "pending" || row.state === "running") && !alive(row.from_instance_id))
              yield* PeerExchange.abandon(row.id, "the sending process is gone")
            // A `session send` turn runs in the sender's process: the receiver's stop request is carried out here
            // and the outcome below records whether the turn really aborted.
            if (
              row.lane === "send" &&
              row.state === "delivered" &&
              row.cancel_requested &&
              row.from_instance_id === PeerIdentity.id
            ) {
              const since = stopping.get(row.id) ?? now
              stopping.set(row.id, since)
              if (now - since < STOP_MS) yield* runState.cancel(row.to_session_id as never)
              else yield* PeerExchange.update(row.id, { state: "failed", result: "stop not confirmed", finished_at: now })
            }
            // Any process in the receiver's directory may ask: the first answer settles the shared row.
            const pending = prompts.get(row.id)
            if (here && row.state === "pending" && !pending && !PeerPresence.headless) {
              const controller = new AbortController()
              prompts.set(row.id, controller)
              yield* prompt(row, controller.signal).pipe(Effect.forkScoped)
            }
            // Settled elsewhere: abort closes this prompt in the clients that show it.
            if (row.state !== "pending" && pending) {
              prompts.delete(row.id)
              pending.abort()
            }
            if (row.lane === "peer" && row.ref_id && (row.state === "running" || row.state === "refused"))
              yield* settleHeld(row)
            const messageID = row.ref_id && row.lane !== "ask" ? deliveredMessageID(row) : undefined
            if (row.state === "delivered" && messageID) {
              const done = outcome(row.to_session_id, messageID)
              if (done)
                yield* PeerExchange.update(row.id, {
                  state: done.aborted ? "cancelled" : done.failed ? "failed" : "completed",
                  tools: JSON.stringify(done.tools),
                  reply_length: done.replyLength,
                  finished_at: now,
                })
            }
            // A `session send` turn another process runs has no live events here: republish it when it changes,
            // and on every tick while it is open so a view opened late still learns that it can be stopped.
            // A peer_send turn is run by the receiving process; another process showing
            // the same session saw nothing. Republish peer-lane turns run elsewhere the same way.
            if (here && messageID && runsElsewhere(row)) {
              const events = turnEvents(row, messageID)
              const signature = JSON.stringify(events.map((event) => ({ ...event, properties: { ...event.properties, time: 0 } })))
              if (row.state === "delivered" || turns.get(row.id) !== signature) {
                turns.set(row.id, signature)
                events.forEach((event, index) => publish(event, `evt_peer_turn_${row.id}_${now}_${index}`))
              }
            }
            if (!here) continue
            // A note this process wrote already reached its own clients.
            if (row.part_id && row.from_instance_id !== PeerIdentity.id && shown.get(row.id) !== row.rev) {
              shown.set(row.id, row.rev)
              const part = partEvent(row)
              if (part)
                GlobalBus.emit("event", {
                  directory: ctx.directory,
                  project: ctx.project.id,
                  payload: {
                    id: `evt_peer_${row.id}_${row.rev}`,
                    type: "message.part.updated",
                    properties: { sessionID: row.to_session_id, part, time: now },
                  },
                })
            }
          }

          const asks = PeerPresence.headless
            ? []
            : PeerRelay.pending(
                rows.filter((row) => row.to_directory === directory).map((row) => row.id),
              ).filter((ask) => ask.from_instance_id !== PeerIdentity.id)
          for (const ask of asks) {
            if (!alive(ask.from_instance_id)) {
              yield* PeerRelay.settle(ask.id, "closed")
              continue
            }
            if (askPrompts.has(ask.id)) continue
            const controller = new AbortController()
            askPrompts.set(ask.id, controller)
            yield* PeerRelay.claim(ask.id)
            yield* relay(rows.find((row) => row.id === ask.exchange_id)!, ask, controller.signal).pipe(Effect.forkScoped)
          }
          for (const [id, controller] of askPrompts) {
            if (PeerRelay.get(id)?.state === "pending") continue
            askPrompts.delete(id)
            controller.abort()
          }
        })

        yield* Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(TICK_MS)
            yield* tick.pipe(Effect.catchCause((cause) => Effect.logWarning("peer watch failed", { cause })))
          }
        }).pipe(Effect.forkScoped)

        return { directory }
      }),
    )

    const init = Effect.fn("PeerWatch.init")(function* () {
      yield* InstanceState.get(state)
    })

    return Service.of({ init })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Permission.node, PeerMessage.node, EventV2Bridge.node, SessionRunState.node] })

export * as PeerWatch from "./watch"
