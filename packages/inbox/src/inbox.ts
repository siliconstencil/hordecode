import { Brand, Context, Deferred, Effect, Layer, Scope, Option } from "effect"
import { Database, eq, and, gte, lte, inArray } from "@opencode-ai/core/storage"
import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import { Bus } from "@opencode-ai/bus"
import { SupervisorRegistryService } from "@opencode-ai/supervisor"
import { Session } from "@opencode-ai/core/session"
import { sql } from "drizzle-orm"
import { PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { MessageID, PartID } from "@opencode-ai/core/session/schema"
import { InboxArrived } from "@opencode-ai/supervisor/events"
import { lookupOutcome } from "@opencode-ai/supervisor/outcome-ref"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { Log } from "@opencode-ai/core/util"
import { InboxTable, type InboxRow } from "./inbox.sql"
import { enqueueInboxRow } from "./enqueue"
import { InboxReceiverNotFound } from "./inbox-errors"
import { cleanFailureText, renderInboxRow, renderSupervisorNotification } from "./render"
import { sessionPromptRef, inboxServiceRef, defaultModelRef } from "./inbox-ref"
import { isInterrupted, clearInterrupted } from "./interrupt-latch"

import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
const log = Log.create({ service: "inbox" })

const GC_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_DRAIN_PER_TURN = 100
const MAX_REPORTED = 256

// Whether a stored `supervisor wait` result of the receiver holds what this notice says. The text is compared: the notice
// of an earlier answer, or one whose wait output was cut, still arrives. Reads the parts written since the notice.
function readByWait(row: InboxRow) {
  const text = (row.content as { text?: string }).text
  if (!text || !row.sender_supervisor_id) return false
  const outputs = Database.use((db) =>
    db
      .select({ output: sql<string | null>`json_extract(${PartTable.data}, '$.state.output')` })
      .from(PartTable)
      .where(
        and(
          eq(PartTable.session_id, row.receiver_session_id),
          gte(PartTable.time_updated, row.created_at),
          sql`json_extract(${PartTable.data}, '$.state.metadata.waited') = ${row.sender_supervisor_id}`,
          sql`json_extract(${PartTable.data}, '$.state.status') = 'completed'`,
        ),
      )
      .all(),
  )
  return outputs.some(({ output }) => {
    const result = parseWait(output)
    if (!result) return false
    if (typeof result.error === "string") return text.includes(`\nError: ${cleanFailureText(result.error)}\n`)
    if (result.lastOutcome === "cancelled") return text.includes(" was cancelled.\n")
    const body = result.structured === undefined ? result.result : JSON.stringify(result.structured)
    return typeof body === "string" && text.includes(`\nResult: ${body}\n`)
  })
}

function parseWait(output: string | null) {
  try {
    return JSON.parse(output ?? "") as { result?: unknown; structured?: unknown; error?: unknown; lastOutcome?: unknown }
  } catch {
    return undefined
  }
}

// A "stuck" alert describes a moment; queued ones were never pruned (4 rows 27 days old
// in a real database) and would reach a resumed session as stale news. After this age a queued stuck alert is marked
// expired (kept, never drained) and then removed with the delivered rows. Results and notifications stay queued.
export const STUCK_ALERT_TTL_MS = 24 * 60 * 60 * 1000

export function gcInboxRows(cutoffMs: number, now = Date.now()) {
  return Effect.sync(() =>
    Database.use((db) => {
      db.update(InboxTable)
        .set({ state: "expired" as const, delivered_at: now })
        .where(
          and(
            eq(InboxTable.state, "queued"),
            eq(InboxTable.type, "supervisor.stuck"),
            lte(InboxTable.created_at, now - STUCK_ALERT_TTL_MS),
          ),
        )
        .run()
      db.delete(InboxTable)
        .where(and(inArray(InboxTable.state, ["delivered", "expired"]), lte(InboxTable.delivered_at, cutoffMs)))
        .run()
    }),
  )
}

export { InboxReceiverNotFound } from "./inbox-errors"

function errorText(error: unknown): string {
  if (!error || typeof error !== "object" || !("data" in error)) return "provider error"
  const data = (error as { data?: unknown }).data
  if (!data || typeof data !== "object" || !("message" in data)) return "provider error"
  const message = (data as { message?: unknown }).message
  return typeof message === "string" ? message : "provider error"
}

// The running cost of one supervisor's session tree, summed from the same
// session rows the TUI reads.
export function sessionTreeCost(root: string): Effect.Effect<number> {
  return Effect.sync(() =>
    Database.use((db) => {
      const rows = db.all<{ cost: number }>(
        sql`WITH RECURSIVE tree(id) AS (
              SELECT ${root} UNION ALL SELECT s.id FROM session s JOIN tree t ON s.parent_id = t.id
            )
            SELECT coalesce(sum(cost), 0) AS cost FROM session WHERE id IN (SELECT id FROM tree)`,
      )
      return Number(rows[0]?.cost ?? 0)
    }),
  )
}

// Hordecode-own (peer visibility): a text row from another session tree is a peer message, not the receiver's
// user: its part carries the marker the authority checks and the transcript label read.
export function peerProvenance(row: { type: string; sender_session_id: string | null; receiver_session_id: string; content: unknown }) {
  if (row.type !== "text" || !row.sender_session_id) return undefined
  const session = (id: string) =>
    Database.use((db) =>
      db
        .select({ parentID: SessionTable.parent_id, title: SessionTable.title })
        .from(SessionTable)
        .where(eq(SessionTable.id, id as SessionID))
        .get(),
    )
  const root = (id: string) => {
    const seen = new Set<string>()
    let cursor = id
    for (;;) {
      seen.add(cursor)
      const parent = session(cursor)?.parentID
      if (!parent || seen.has(parent)) return cursor
      cursor = parent
    }
  }
  if (root(row.sender_session_id) === root(row.receiver_session_id)) return undefined
  return {
    peer: "peer-db/1",
    peer_lane: "send",
    peer_from: row.sender_session_id as string,
    peer_from_name: session(row.sender_session_id)?.title ?? "",
    peer_text: (row.content as { text?: string }).text ?? "",
  }
}

export interface DrainSeed {
  agent: string
  model: { providerID: string & Brand.Brand<"ProviderID">; modelID: string & Brand.Brand<"ModelID"> }
}

/**
 * Resolve the {agent, model} a drained synthetic user message should carry,
 * via a layered cheapest-first fallback. Exported for unit testing.
 *
 *  1. A prior real (non-system) model-bearing message. Cross-slice ONLY for a standing
 *     peer (mode === "peer"); slice-scoped for every other receiver.
 *  2. A true turnCount-0 / empty-slice peer: agent from the registry row, model from the
 *     project default resolver via defaultModelRef.
 *  3. Neither -> undefined; caller keeps the rows durable and logs.
 */
export function resolveDrainSeed(
  sessions: Session.Interface,
  reg: SupervisorRegistryService.Interface,
  sessionID: SessionID,
  supervisorID: string,
): Effect.Effect<DrainSeed | undefined> {
  type MessageInfoWithModel = { role: unknown; model?: { providerID?: unknown }; agent?: unknown }
  return Effect.gen(function* () {
    const supervisor = yield* reg.get(sessionID, supervisorID)
    const crossSlice = supervisor?.mode === "peer"
    let deleted = false
    const match = yield* sessions.findMessage(
      sessionID,
      (m) => {
        const info = m.info as MessageInfoWithModel
        return (
          (info.role === "user" || info.role === "assistant") &&
          "model" in m.info &&
          info.model !== undefined &&
          info.model.providerID !== "system" &&
          "agent" in m.info &&
          info.agent !== "system"
        )
      },
      { agentID: crossSlice ? "*" : supervisorID },
    ).pipe(
      // Deleted while its rows waited: there is no session left to write a turn into.
      Effect.catchTag("NotFoundError", () => {
        deleted = true
        return Effect.succeedNone
      }),
    )
    if (Option.isSome(match)) {
      const info = match.value.info as MessageInfoWithModel
      if ("model" in info && info.model && "agent" in info) {
        return { agent: info.agent as string, model: info.model as { providerID: string & Brand.Brand<"ProviderID">; modelID: string & Brand.Brand<"ModelID"> } }
      }
    }
    if (deleted) return undefined
    const resolver = defaultModelRef.current
    if (supervisor && resolver) {
      const model = yield* resolver.defaultModel().pipe(Effect.catch(() => Effect.succeed(undefined as { providerID: string; modelID: string } | undefined)))
      if (!model) return undefined
      return {
        agent: supervisor.agent,
        model: { providerID: model.providerID as string & Brand.Brand<"ProviderID">, modelID: model.modelID as string & Brand.Brand<"ModelID"> },
      }
    }
    return undefined
  })
}

export interface SendInput {
  receiverSessionID: SessionID
  receiverSupervisorID: string
  senderSessionID?: SessionID
  senderSupervisorID?: string
  content: string
  type?: string
}

export interface SendResult { inboxID: string }

export interface Interface {
  readonly send: (input: SendInput) => Effect.Effect<SendResult, InboxReceiverNotFound>
  readonly drain: (sessionID: SessionID, supervisorID: string) => Effect.Effect<number>
  // Lets the loop tell whether a queue still has queued
  // rows after its run ends, without draining them outside the run.
  readonly pending: (sessionID: SessionID, supervisorID: string) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Inbox") {}

export const layer: Layer.Layer<Service, never, Bus.Service | SupervisorRegistryService.Service | Session.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const reg = yield* SupervisorRegistryService.Service
    const sessions = yield* Session.Service
    const scope = yield* Scope.Scope
    // One drain at a time per lane: two drains that both select the same queued rows
    // would otherwise write the synthetic message twice. The delivered state is the
    // durable backstop for a second drain that starts after the first commits.
    const drainLocks = KeyedMutex.makeUnsafe<string>()
    // Startup bookkeeping: a busy delete must not fail the inbox layer.
    yield* waitWriterIdle("inbox.gc")
    yield* gcInboxRows(Date.now() - GC_TTL_MS).pipe(Effect.ignoreCause({ log: "Warn", message: "inbox gc-on-init failed" }))
    log.info("inbox gc-on-init complete")
    // A message clears a child's interrupt latch only when it is an explicit
    // external turn: a session send from the parent, a peer, or the user. A
    // progress report from the child's own descendant must not wake it.
    const clearsLatch = (receiverID: SessionID, senderID: SessionID | undefined) =>
      Effect.sync(() =>
        Database.use((db) => {
          const receiverRow = db
            .select({ parentID: SessionTable.parent_id })
            .from(SessionTable)
            .where(eq(SessionTable.id, receiverID))
            .get() as { parentID: string | null } | undefined
          if (!receiverRow?.parentID) return false
          if (!senderID || senderID === receiverID) return true
          const seen = new Set<SessionID>()
          let cursor: SessionID | null = senderID
          while (cursor !== null && !seen.has(cursor)) {
            seen.add(cursor)
            if (cursor === receiverID) return false
            const row = db
              .select({ parentID: SessionTable.parent_id })
              .from(SessionTable)
              .where(eq(SessionTable.id, cursor))
              .get() as { parentID: SessionID | null } | undefined
            cursor = row?.parentID ?? null
          }
          return true
        }),
      )
    // The last message a wake reported, by child.
    const reported = new Map<string, string>()
    const send: Interface["send"] = Effect.fn("Inbox.send")(function* (input: SendInput) {
      const receiverSupervisorID = input.receiverSupervisorID
      const senderSupervisorID = input.senderSupervisorID
      // Both send and the supervisor stuck scan enqueue through this one
      // validated insert; a direct insert would bypass send validation.
      // MiMo v0.1.11 inbox.ts:145-155 rejects a dead receiver.
      const enqueued = yield* enqueueInboxRow((sessionID, supervisorID) => reg.get(sessionID, supervisorID), input)
      const receiver = enqueued.receiver
      const inboxID = enqueued.inboxID
      if (receiverSupervisorID === "main" && (input.type ?? "text") === "text" && senderSupervisorID != null) {
        log.warn("inbox.monitoring: main-destined child-origin text row", { receiverSessionID: input.receiverSessionID, senderSessionID: input.senderSessionID, senderSupervisorID, inboxID })
      }
      yield* bus.publish(InboxArrived, { receiverSessionID: input.receiverSessionID, receiverSupervisorID, ...(input.senderSessionID !== undefined ? { senderSessionID: input.senderSessionID } : {}), ...(senderSupervisorID !== undefined ? { senderSupervisorID } : {}), inboxID, type: enqueued.type })
      // A message addressed to a child acts as that child's user turn: clear the
      // interrupt latch so the wake below is not suppressed forever. A root
      // session's latch is untouched; only its own user source clears it.
      const promptRef = sessionPromptRef.current
      const latched = isInterrupted(input.receiverSessionID)
      const external = latched ? yield* clearsLatch(input.receiverSessionID, input.senderSessionID) : true
      if (!promptRef) {
        log.warn("inbox.send: sessionPromptRef.current undefined — wake skipped", { receiverSupervisorID })
      } else if (latched && !external) {
        // A descendant's report does not wake an interrupted child. Row + bus
        // event remain durable; the wake is suppressed.
        log.info("inbox.send: wake suppressed by interrupt latch", {
          receiverSessionID: input.receiverSessionID,
          receiverSupervisorID,
          inboxID,
        })
      } else {
        if (latched) clearInterrupted(input.receiverSessionID)
        const wake = promptRef.loop({ sessionID: input.receiverSessionID, agentID: receiverSupervisorID })
        // Report a woken peer/subagent turn back to its parent and clear the
        // stale cancelled outcome. Never for a supervisor_notification (recursion).
        const parentSessionID = (yield* sessions.get(input.receiverSessionID).pipe(
          // Deleted between the insert and here: the same answer as a receiver that was never there.
          Effect.mapError(
            () => new InboxReceiverNotFound({ receiverSessionID: input.receiverSessionID, receiverSupervisorID }),
          ),
        )).parentID
        const reportBack =
          (input.type ?? "text") !== "supervisor_notification" &&
          receiver.mode !== "main" &&
          parentSessionID !== undefined
        const cost = reportBack
          ? Number((yield* sessionTreeCost(input.receiverSessionID)).toFixed(4))
          : undefined
        const notifyParent = (status: "completed" | "failed", detail: { result?: string; error?: string }) =>
          send({
            receiverSessionID: parentSessionID!,
            receiverSupervisorID: receiver.parentSupervisorID ?? "main",
            senderSessionID: input.receiverSessionID,
            senderSupervisorID: receiverSupervisorID,
            type: "supervisor_notification",
            content: renderSupervisorNotification({
              supervisorID: receiverSupervisorID,
              description: receiver.description,
              status,
              cost,
              ...(status === "completed"
                ? { reportedStatus: "success" as const, result: detail.result ?? "" }
                : { error: detail.error ?? "" }),
            }),
          })
        // Hordecode-own: a message to a child that is still running joins that run, and the run's own notice (or the
        // result of a foreground call) carries the answer. The wake reports only what came after it, and two wakes that
        // joined one turn report it once.
        const owned = lookupOutcome(input.receiverSessionID, receiverSupervisorID)
        const covered = (messageID: string | undefined) =>
          Effect.gen(function* () {
            const settled = owned ? yield* Deferred.await(owned) : undefined
            if (settled?.status === "cancelled") return true
            const last = settled && "messageID" in settled ? settled.messageID : undefined
            if (messageID === undefined) return settled?.status === "failure"
            if (last !== undefined && messageID <= last) return true
            const key = `${input.receiverSessionID}:${receiverSupervisorID}`
            if (reported.get(key) === messageID) return true
            reported.delete(key)
            reported.set(key, messageID)
            if (reported.size > MAX_REPORTED) reported.delete(reported.keys().next().value!)
            return false
          })
        const run = reportBack
          ? Effect.gen(function* () {
              const before = yield* sessions.findMessage(
                input.receiverSessionID,
                (m) => m.info.role === "assistant",
                { agentID: receiverSupervisorID },
              )
              yield* Effect.matchEffect(wake, {
                onFailure: (error) =>
                  Effect.gen(function* () {
                    if (yield* covered(undefined)) return
                    const message = cleanFailureText(String(error))
                    yield* reg.updateStatus(input.receiverSessionID, receiverSupervisorID, {
                      status: "idle",
                      lastOutcome: "failure",
                      lastError: message,
                    })
                    yield* notifyParent("failed", { error: message })
                  }),
                onSuccess: () =>
                  Effect.gen(function* () {
                    const after = yield* sessions.findMessage(
                      input.receiverSessionID,
                      (m) => m.info.role === "assistant",
                      { agentID: receiverSupervisorID },
                    )
                    if (Option.isNone(after)) return
                    if (Option.isSome(before) && before.value.info.id === after.value.info.id) return
                    if (yield* covered(after.value.info.id)) return
                    const text = after.value.parts
                      .flatMap((p) => (p.type === "text" && !p.ignored ? [p.text] : []))
                      .join("\n")
                      .trim()
                    if (!text) {
                      // A woken turn can end with a provider/budget error and no text part.
                      // Report it as failed instead of leaving the parent waiting.
                      const error = after.value.info.role === "assistant" ? after.value.info.error : undefined
                      if (error) {
                        const message = errorText(error)
                        yield* reg.updateStatus(input.receiverSessionID, receiverSupervisorID, {
                          status: "idle",
                          lastOutcome: "failure",
                          lastError: message,
                        })
                        yield* notifyParent("failed", { error: message })
                      }
                      return
                    }
                    yield* reg.updateStatus(input.receiverSessionID, receiverSupervisorID, {
                      status: "idle",
                      lastOutcome: "success",
                    })
                    yield* notifyParent("completed", { result: text })
                  }),
              })
            })
          : wake
        yield* run.pipe(
          Effect.tapError((e) => Effect.logWarning(`[inbox loop wake] ${e}`)),
          Effect.ignore,
          Effect.forkIn(scope),
        )
      }
      return { inboxID }
    })
    const drainRows = Effect.fn("Inbox.drainRows")(function* (sessionID: SessionID, supervisorID: string) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(InboxTable)
            .where(
              and(
                eq(InboxTable.receiver_session_id, sessionID),
                eq(InboxTable.receiver_supervisor_id, supervisorID),
                eq(InboxTable.state, "queued"),
              ),
            )
            .orderBy(InboxTable.id)
            .limit(MAX_DRAIN_PER_TURN)
            .all(),
        ),
      )
      if (rows.length === 0) return 0
      // Hordecode-own: the caller of `supervisor wait` has the result already; its notice is closed without a message.
      const read = rows.filter((row) => row.type === "supervisor_notification" && readByWait(row))
      if (read.length > 0) {
        yield* waitWriterIdle("inbox.drain.read")
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(InboxTable)
              .set({ state: "delivered" as const, delivered_at: Date.now() })
              .where(inArray(InboxTable.id, read.map((row) => row.id)))
              .run(),
          ),
        )
        for (const row of read) rows.splice(rows.indexOf(row), 1)
        if (rows.length === 0) return 0
      }
      const seed = yield* resolveDrainSeed(sessions, reg, sessionID, supervisorID)
      if (!seed) {
        log.warn("inbox.drain: no model source (no prior model-bearing message, registry row, or default-model ref) — leaving rows durable", {
          sessionID,
          supervisorID,
          pending: rows.length,
        })
        return 0
      }
      const rendered = rows.flatMap((row) => {
        const text = renderInboxRow(row)
        if (text.trim().length > 0) return [{ row, text }]
        log.warn("inbox.drain: dropping row that rendered blank (would produce an empty user text part)", {
          sessionID,
          supervisorID,
          rowID: row.id,
          type: row.type,
        })
        return []
      })
      // The drain's writes are sync legacy writes on every delivered turn: wait for an open
      // Effect-client transaction before each one (updateMessage/updatePart yield in between).
      // MiMo 0.1.12 inbox/inbox.ts:165 writes directly: one sync connection (storage/db.bun.ts:5).
      if (rendered.length === 0) {
        yield* waitWriterIdle("inbox.drain.drop")
        yield* Effect.sync(() => Database.use((db) => db.delete(InboxTable).where(inArray(InboxTable.id, rows.map((r) => r.id))).run()))
        return 0
      }
      // Hordecode-own: the message id is persisted on the rows before the write, so a
      // drain that dies between the write and the state update re-uses the same
      // message and part ids and rewrites them in place instead of delivering twice
      // (peer path precedent: opencode/src/peer/message.ts msg_peer_<id>).
      const reserved = rendered.find((entry) => entry.row.delivery_message_id)?.row.delivery_message_id
      const msgID = reserved ?? MessageID.ascending()
      if (!reserved || rendered.some((entry) => !entry.row.delivery_message_id)) {
        yield* waitWriterIdle("inbox.drain.reserve")
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(InboxTable)
              .set({ delivery_message_id: msgID })
              .where(inArray(InboxTable.id, rendered.map((entry) => entry.row.id)))
              .run(),
          ),
        )
      }
      const now = Date.now()
      yield* sessions.updateMessage({ id: msgID, role: "user" as const, sessionID, agentID: supervisorID, time: { created: now }, agent: seed.agent, model: seed.model as { providerID: Brand.Brand<"ProviderID"> & string; modelID: Brand.Brand<"ModelID"> & string } })
      for (const entry of rendered) {
        const metadata = peerProvenance(entry.row)
        yield* sessions.updatePart({ id: PartID.make(`prt_${msgID.slice(4)}_${entry.row.id}`), messageID: msgID, sessionID, type: "text" as const, synthetic: true, text: entry.text, ...(metadata ? { metadata } : {}) })
      }
      yield* waitWriterIdle("inbox.drain.ack")
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(InboxTable)
            .set({ state: "delivered" as const, delivery_message_id: msgID, delivered_at: now })
            .where(inArray(InboxTable.id, rendered.map((entry) => entry.row.id)))
            .run(),
        ),
      )
      return rendered.length
    })
    const drain = Effect.fn("Inbox.drain")(function* (sessionID: SessionID, supervisorID: string) {
      return yield* drainLocks.withLock(`${sessionID}:${supervisorID}`)(drainRows(sessionID, supervisorID))
    })
    // Existence check for the loop's post-run re-check.
    const pending = Effect.fn("Inbox.pending")(function* (sessionID: SessionID, supervisorID: string) {
      return yield* Effect.sync(() =>
        Database.use(
          (db) =>
            db
              .select({ id: InboxTable.id })
              .from(InboxTable)
              .where(
                and(
                  eq(InboxTable.receiver_session_id, sessionID),
                  eq(InboxTable.receiver_supervisor_id, supervisorID),
                  eq(InboxTable.state, "queued"),
                ),
              )
              .limit(1)
              .all().length > 0,
        ),
      )
    })
    const impl = Service.of({
      send,
      drain,
      pending,
    })
    inboxServiceRef.current = impl
    yield* Effect.addFinalizer(() => Effect.sync(() => { if (inboxServiceRef.current === impl) inboxServiceRef.current = undefined }))
    return impl
  }),
)

