import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/session.sql"
import { Session } from "@/session/session"
import { MessageID, PartID } from "@/session/schema"
import type { SessionID } from "@/session/schema"
import { Log } from "@opencode-ai/core/util"
import { and, eq, gte, inArray, lte, ne, sql } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { ulid } from "ulid"
import { PeerAuditTable, PeerInstanceTable, PeerMessageTable } from "./sql"
import type { PeerAuditAction, PeerMessageRow, PeerMessageState } from "./sql"
import { PROTOCOL, STALE_MS } from "./identity"
import { peerDrainRef } from "@opencode-ai/core/session/peer-ref"
import { PeerIdentity } from "./identity"

const log = Log.create({ service: "peer-message" })

// XH slice 1 limits (OD7). Every value is checked at send; the recipient
// re-checks the ones that decide whether a queued row becomes an effect.
export const LIMITS = {
  textBytes: 16 * 1024,
  hop: 3,
  perMinute: 10,
  burst: 20,
  queue: 100,
  ttlMs: 24 * 60 * 60 * 1000,
  claimStaleMs: 60 * 1000,
  drainRows: 50,
  drainBytes: 64 * 1024,
  auditRetentionMs: 7 * 24 * 60 * 60 * 1000,
} as const

export class PeerRejected extends Schema.TaggedErrorClass<PeerRejected>()("PeerRejected", {
  reason: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `peer message rejected: ${this.reason} (${this.detail})`
  }
}

export interface SendInput {
  senderInstanceId: string
  senderDirectory: string
  senderSessionId?: string
  senderName?: string
  receiverInstanceId: string
  receiverSessionId: string
  messageId: string
  text: string
  conversationId?: string
  replyTo?: string
  hop?: number
  ttlMs?: number
}

export interface SendResult {
  id: string
  messageId: string
  state: PeerMessageState
  duplicate: boolean
  receiverInstanceId: string
  receiverSessionId: string
  expiresAt: number
}

export interface ReceiptRow {
  id: string
  messageId: string
  state: PeerMessageState
  receiverInstanceId: string
  receiverSessionId: string
  senderInstanceId: string
  createdAt: number
  deliveredAt: number | null
  expiresAt: number
}

export interface DrainInput {
  instanceId: string
  sessionId: string
  /** Lane whose agent/model seed the synthetic user message. */
  agentID?: string
  maxRows?: number
  maxBytes?: number
}

export interface DrainResult {
  claimed: number
  delivered: number
  deferred: boolean
}

export interface SweepResult {
  requeued: number
  expired: number
  prunedAudit: number
}

export interface Interface {
  readonly init: () => Effect.Effect<void>
  readonly send: (input: SendInput) => Effect.Effect<SendResult, PeerRejected>
  readonly receipt: (input: { instanceId: string; messageId: string }) => Effect.Effect<ReceiptRow[]>
  readonly drain: (input: DrainInput) => Effect.Effect<DrainResult>
  // Sessions with at least one queued, unexpired row for this instance.
  readonly pending: (input: { instanceId: string }) => Effect.Effect<string[]>
  readonly sweep: () => Effect.Effect<SweepResult>
  readonly list: (input?: { directory?: string }) => Effect.Effect<
    { id: string; pid: number; directory: string; version: string; startedAt: number; heartbeatAt: number }[]
  >
}

export class Service extends Context.Service<Service, Interface>()("@opencode/PeerMessage") {}

// Rate limit is per sender process and survives nothing: it protects the
// receiving instance from a runaway loop, it is not an accounting ledger.
const buckets = new Map<string, { tokens: number; at: number }>()

export function resetRateLimits() {
  buckets.clear()
}

function takeToken(sender: string, now: number): boolean {
  if (buckets.size > 512 && !buckets.has(sender)) buckets.clear()
  const current = buckets.get(sender) ?? { tokens: LIMITS.burst, at: now }
  const refill = ((now - current.at) / 60_000) * LIMITS.perMinute
  const tokens = Math.min(LIMITS.burst, current.tokens + refill)
  if (tokens < 1) {
    buckets.set(sender, { tokens, at: now })
    return false
  }
  buckets.set(sender, { tokens: tokens - 1, at: now })
  return true
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

// Slice 1 keeps newlines and tabs; every other C0 control and DEL is removed
// before the text can reach a message part. The envelope and slash-command
// inertness are slice 3.
export function sanitizeText(text: string): string {
  return text.replace(CONTROL_CHARS, "")
}

const encoder = new TextEncoder()

export function textBytes(text: string): number {
  return encoder.encode(text).length
}

type Seed = {
  agent: string
  model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
}

function seedOf(info: unknown): Seed | undefined {
  const value = info as { role?: unknown; agent?: unknown; model?: { providerID?: unknown; modelID?: unknown } }
  if (value.role !== "user" && value.role !== "assistant") return undefined
  if (typeof value.agent !== "string" || value.agent === "system") return undefined
  if (!value.model || typeof value.model.providerID !== "string" || typeof value.model.modelID !== "string") return undefined
  if (value.model.providerID === "system") return undefined
  return {
    agent: value.agent,
    model: {
      providerID: value.model.providerID as ProviderV2.ID,
      modelID: value.model.modelID as ModelV2.ID,
    },
  }
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const sessions = yield* Session.Service

    const audit = Effect.fnUntraced(function* (input: {
      instanceId: string
      peerId?: string
      action: PeerAuditAction
      directory?: string
      reason?: string
    }) {
      yield* db
        .insert(PeerAuditTable)
        .values({
          id: ulid(),
          at: Date.now(),
          instance_id: input.instanceId,
          peer_id: input.peerId ?? null,
          action: input.action,
          directory: input.directory ?? null,
          reason: input.reason ?? null,
        })
        .run()
        .pipe(Effect.orDie)
    })

    const sweep = Effect.fn("PeerMessage.sweep")(function* () {
      const now = Date.now()
      const expiredRows = yield* db
        .update(PeerMessageTable)
        .set({ state: "expired", claim_id: null, claimed_at: null })
        .where(and(inArray(PeerMessageTable.state, ["queued", "delivering", "held"]), lte(PeerMessageTable.expires_at, now)))
        .returning({ id: PeerMessageTable.id })
        .all()
        .pipe(Effect.orDie)
      const requeuedRows = yield* db
        .update(PeerMessageTable)
        .set({ state: "queued", claim_id: null, claimed_at: null })
        .where(and(eq(PeerMessageTable.state, "delivering"), lte(PeerMessageTable.claimed_at, now - LIMITS.claimStaleMs)))
        .returning({ id: PeerMessageTable.id })
        .all()
        .pipe(Effect.orDie)
      const prunedRows = yield* db
        .delete(PeerAuditTable)
        .where(lte(PeerAuditTable.at, now - LIMITS.auditRetentionMs))
        .returning({ id: PeerAuditTable.id })
        .all()
        .pipe(Effect.orDie)
      if (expiredRows.length > 0 || requeuedRows.length > 0) {
        log.info("peer sweep", { expired: expiredRows.length, requeued: requeuedRows.length, pruned: prunedRows.length })
      }
      return { requeued: requeuedRows.length, expired: expiredRows.length, prunedAudit: prunedRows.length }
    })

    const init = Effect.fn("PeerMessage.init")(function* () {
      yield* sweep().pipe(
        Effect.catchCause((cause) => Effect.logWarning("peer boot sweep failed", { cause })),
      )
    })

    const list = Effect.fn("PeerMessage.list")(function* (input?: { directory?: string }) {
      const cutoff = Date.now() - STALE_MS
      const rows = yield* db
        .select()
        .from(PeerInstanceTable)
        .where(
          and(
            eq(PeerInstanceTable.state, "active"),
            eq(PeerInstanceTable.protocol, PROTOCOL),
            gte(PeerInstanceTable.heartbeat_at, cutoff),
            input?.directory ? eq(PeerInstanceTable.directory, input.directory) : undefined,
          ),
        )
        .all()
        .pipe(Effect.orDie)
      return rows.map((row) => ({
        id: row.id,
        pid: row.pid,
        directory: row.directory,
        version: row.version,
        startedAt: row.started_at,
        heartbeatAt: row.heartbeat_at,
      }))
    })

    const pending = Effect.fn("PeerMessage.pending")(function* (input: { instanceId: string }) {
      const now = Date.now()
      const rows = yield* db
        .selectDistinct({ session: PeerMessageTable.receiver_session_id })
        .from(PeerMessageTable)
        .where(
          and(
            eq(PeerMessageTable.receiver_instance_id, input.instanceId),
            eq(PeerMessageTable.state, "queued"),
            gte(PeerMessageTable.expires_at, now),
          ),
        )
        .all()
        .pipe(Effect.orDie)
      return rows.map((row) => row.session)
    })

    const receipt = Effect.fn("PeerMessage.receipt")(function* (input: { instanceId: string; messageId: string }) {
      const rows = yield* db
        .select()
        .from(PeerMessageTable)
        .where(
          and(
            eq(PeerMessageTable.message_id, input.messageId),
            sql`(${PeerMessageTable.receiver_instance_id} = ${input.instanceId} OR ${PeerMessageTable.sender_instance_id} = ${input.instanceId})`,
          ),
        )
        .all()
        .pipe(Effect.orDie)
      return rows.map((row) => ({
        id: row.id,
        messageId: row.message_id,
        state: row.state,
        receiverInstanceId: row.receiver_instance_id,
        receiverSessionId: row.receiver_session_id,
        senderInstanceId: row.sender_instance_id,
        createdAt: row.created_at,
        deliveredAt: row.delivered_at,
        expiresAt: row.expires_at,
      }))
    })

    const send = Effect.fn("PeerMessage.send")(function* (input: SendInput) {
      const now = Date.now()
      const text = sanitizeText(input.text)
      if (text.trim().length === 0) return yield* Effect.fail(new PeerRejected({ reason: "empty", detail: "text is empty after sanitizing" }))
      const bytes = textBytes(text)
      if (bytes > LIMITS.textBytes)
        return yield* Effect.fail(new PeerRejected({ reason: "text-too-large", detail: `${bytes} bytes > ${LIMITS.textBytes}` }))
      const hop = input.hop ?? 0
      if (hop < 0 || hop > LIMITS.hop)
        return yield* Effect.fail(new PeerRejected({ reason: "hop-exceeded", detail: `hop ${hop} > ${LIMITS.hop}` }))
      if (!input.messageId || input.messageId.length > 128)
        return yield* Effect.fail(new PeerRejected({ reason: "bad-message-id", detail: "message id must be 1..128 chars" }))

      const duplicate = yield* db
        .select({ id: PeerMessageTable.id, state: PeerMessageTable.state, expires_at: PeerMessageTable.expires_at })
        .from(PeerMessageTable)
        .where(
          and(
            eq(PeerMessageTable.receiver_session_id, input.receiverSessionId),
            eq(PeerMessageTable.sender_instance_id, input.senderInstanceId),
            eq(PeerMessageTable.message_id, input.messageId),
            ne(PeerMessageTable.state, "failed"),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      if (duplicate) {
        yield* audit({
          instanceId: input.senderInstanceId,
          peerId: input.receiverInstanceId,
          action: "dedup",
          directory: input.senderDirectory,
          reason: "duplicate message_id",
        })
        return {
          id: duplicate.id,
          messageId: input.messageId,
          state: duplicate.state,
          duplicate: true,
          receiverInstanceId: input.receiverInstanceId,
          receiverSessionId: input.receiverSessionId,
          expiresAt: duplicate.expires_at,
        }
      }

      const target = yield* db
        .select()
        .from(PeerInstanceTable)
        .where(
          and(
            eq(PeerInstanceTable.id, input.receiverInstanceId),
            eq(PeerInstanceTable.state, "active"),
            gte(PeerInstanceTable.heartbeat_at, now - STALE_MS),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      if (!target)
        return yield* Effect.fail(new PeerRejected({ reason: "unknown-instance", detail: "receiver is not an active instance" }))
      if (target.protocol !== PROTOCOL)
        return yield* Effect.fail(new PeerRejected({ reason: "protocol", detail: `receiver advertises ${target.protocol}` }))

      const session = yield* db
        .select({ id: SessionTable.id, directory: SessionTable.directory })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.receiverSessionId as SessionID))
        .get()
        .pipe(Effect.orDie)
      if (!session)
        return yield* Effect.fail(new PeerRejected({ reason: "unknown-session", detail: "receiver session does not exist" }))
      if (session.directory !== target.directory)
        return yield* Effect.fail(
          new PeerRejected({ reason: "directory-mismatch", detail: "receiver session is not in the receiver instance directory" }),
        )

      if (!takeToken(input.senderInstanceId, now))
        return yield* Effect.fail(new PeerRejected({ reason: "rate-limit", detail: `${LIMITS.perMinute}/min with burst ${LIMITS.burst}` }))

      const queued = yield* db
        .select({ n: sql<number>`count(*)` })
        .from(PeerMessageTable)
        .where(
          and(
            eq(PeerMessageTable.sender_instance_id, input.senderInstanceId),
            inArray(PeerMessageTable.state, ["queued", "delivering"]),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      if ((queued?.n ?? 0) >= LIMITS.queue)
        return yield* Effect.fail(new PeerRejected({ reason: "queue-full", detail: `${LIMITS.queue} queued per sender` }))

      const ttl = Math.min(input.ttlMs ?? LIMITS.ttlMs, LIMITS.ttlMs)
      if (ttl <= 0) return yield* Effect.fail(new PeerRejected({ reason: "bad-ttl", detail: "ttl must be positive" }))
      const row = {
        id: ulid(),
        message_id: input.messageId,
        conversation_id: input.conversationId ?? null,
        reply_to: input.replyTo ?? null,
        receiver_session_id: input.receiverSessionId,
        receiver_instance_id: input.receiverInstanceId,
        receiver_directory: target.directory,
        sender_instance_id: input.senderInstanceId,
        sender_directory: input.senderDirectory,
        sender_session_id: input.senderSessionId ?? null,
        sender_name: input.senderName ?? null,
        body: text,
        state: "queued" as const,
        claim_id: null,
        claimed_at: null,
        delivered_at: null,
        expires_at: now + ttl,
        hop,
        created_at: now,
      }
      yield* db.insert(PeerMessageTable).values(row).run().pipe(Effect.orDie)
      yield* audit({
        instanceId: input.senderInstanceId,
        peerId: input.receiverInstanceId,
        action: "send",
        directory: input.senderDirectory,
      })
      log.info("peer message queued", { id: row.id, receiver: input.receiverInstanceId, bytes })
      return {
        id: row.id,
        messageId: row.message_id,
        state: row.state,
        duplicate: false,
        receiverInstanceId: row.receiver_instance_id,
        receiverSessionId: row.receiver_session_id,
        expiresAt: row.expires_at,
      }
    })

    const claim = Effect.fnUntraced(function* (input: Required<Pick<DrainInput, "instanceId" | "sessionId">> & DrainInput) {
      const now = Date.now()
      const maxRows = input.maxRows ?? LIMITS.drainRows
      const maxBytes = input.maxBytes ?? LIMITS.drainBytes
      const claimId = ulid()
      const candidates = yield* db
        .select({ id: PeerMessageTable.id, bytes: sql<number>`length(${PeerMessageTable.body})` })
        .from(PeerMessageTable)
        .where(
          and(
            eq(PeerMessageTable.receiver_instance_id, input.instanceId),
            eq(PeerMessageTable.receiver_session_id, input.sessionId),
            eq(PeerMessageTable.state, "queued"),
            gte(PeerMessageTable.expires_at, now),
          ),
        )
        .orderBy(PeerMessageTable.id)
        .limit(maxRows * 2)
        .all()
        .pipe(Effect.orDie)
      const picked: string[] = []
      let bytes = 0
      for (const candidate of candidates) {
        if (picked.length >= maxRows) break
        if (picked.length > 0 && bytes + candidate.bytes > maxBytes) break
        picked.push(candidate.id)
        bytes += candidate.bytes
      }
      if (picked.length === 0) return [] as PeerMessageRow[]
      const rows = yield* db
        .update(PeerMessageTable)
        .set({ state: "delivering", claim_id: claimId, claimed_at: now })
        .where(
          and(
            inArray(PeerMessageTable.id, picked),
            eq(PeerMessageTable.receiver_instance_id, input.instanceId),
            eq(PeerMessageTable.receiver_session_id, input.sessionId),
            eq(PeerMessageTable.state, "queued"),
            gte(PeerMessageTable.expires_at, now),
          ),
        )
        .returning()
        .all()
        .pipe(Effect.orDie)
      return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    })

    const markDelivered = Effect.fnUntraced(function* (row: PeerMessageRow) {
      yield* db
        .update(PeerMessageTable)
        .set({ state: "delivered", delivered_at: Date.now(), claim_id: null, claimed_at: null })
        .where(and(eq(PeerMessageTable.id, row.id), eq(PeerMessageTable.claim_id, row.claim_id!)))
        .run()
        .pipe(Effect.orDie)
    })

    const unclaim = Effect.fnUntraced(function* (rows: PeerMessageRow[]) {
      if (rows.length === 0) return
      yield* db
        .update(PeerMessageTable)
        .set({ state: "queued", claim_id: null, claimed_at: null })
        .where(
          and(
            inArray(
              PeerMessageTable.id,
              rows.map((row) => row.id),
            ),
            eq(PeerMessageTable.state, "delivering"),
          ),
        )
        .run()
        .pipe(Effect.orDie)
    })

    const drain = Effect.fn("PeerMessage.drain")(function* (input: DrainInput) {
      const rows = yield* claim(input)
      if (rows.length === 0) return { claimed: 0, delivered: 0, deferred: false } satisfies DrainResult
      if (rows[0].hop > LIMITS.hop) {
        yield* unclaim(rows)
        yield* audit({
          instanceId: input.instanceId,
          action: "refuse",
          directory: rows[0].receiver_directory,
          reason: "hop-exceeded",
        })
        return { claimed: rows.length, delivered: 0, deferred: false } satisfies DrainResult
      }
      const seed = yield* Effect.gen(function* () {
        const messages = yield* sessions
          .messages({ sessionID: input.sessionId as SessionID, limit: 100 })
          .pipe(Effect.catchCause(() => Effect.succeed([])))
        for (let i = messages.length - 1; i >= 0; i--) {
          const info = messages[i]?.info
          if (!info) continue
          const candidate = seedOf(info)
          if (candidate) return candidate
        }
        return undefined
      })
      if (!seed) {
        yield* unclaim(rows)
        log.warn("peer drain deferred: receiver session has no model-bearing message", { sessionID: input.sessionId })
        return { claimed: rows.length, delivered: 0, deferred: true } satisfies DrainResult
      }
      let delivered = 0
      for (const row of rows) {
        yield* sessions.updateMessage({
          id: MessageID.make(`msg_peer_${row.id}`),
          role: "user" as const,
          sessionID: input.sessionId as SessionID,
          agentID: input.agentID ?? seed.agent,
          time: { created: row.created_at },
          agent: seed.agent,
          model: seed.model,
        })
        yield* sessions.updatePart({
          id: PartID.make(`prt_peer_${row.id}`),
          messageID: MessageID.make(`msg_peer_${row.id}`),
          sessionID: input.sessionId as SessionID,
          type: "text" as const,
          synthetic: true,
          text: row.body,
          metadata: {
            peer: "peer-db/1",
            peer_message_id: row.message_id,
            peer_sender_instance_id: row.sender_instance_id,
            peer_sender_directory: row.sender_directory,
            ...(row.reply_to ? { peer_reply_to: row.reply_to } : {}),
          },
        })
        yield* markDelivered(row)
        yield* audit({ instanceId: input.instanceId, peerId: row.sender_instance_id, action: "deliver", directory: row.receiver_directory })
        delivered += 1
      }
      return { claimed: rows.length, delivered, deferred: false } satisfies DrainResult
    })

    const implementation = Service.of({ init, send, receipt, pending, drain, sweep, list })
    const drainRef = {
      drain: (sessionID: string, agentID: string) =>
        drain({ instanceId: PeerIdentity.id, sessionId: sessionID, agentID }).pipe(Effect.map((result) => result.delivered)),
    }
    peerDrainRef.current = drainRef
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (peerDrainRef.current === drainRef) peerDrainRef.current = undefined
      }),
    )
    return implementation
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Database.node, Session.node] })

export * as PeerMessage from "./message"
