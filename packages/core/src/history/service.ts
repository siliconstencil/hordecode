import { Context, Effect, Layer } from "effect"
import { and, asc, desc, eq, sql } from "drizzle-orm"
import { Database } from "../storage"
import { ColdStorage } from "../database/cold"
import { MessageTable, PartTable } from "../session/session.sql"
import type { MessageID, PartID } from "../session/schema"
import { InstanceRef } from "../effect/instance-ref"
import { ProjectID } from "@opencode-ai/project/schema"
import { buildFtsQuery } from "./fts-query"
import { HistoryLatency } from "./latency"
import { basePartId } from "./chunk"
import type { Kind } from "./extract"
import { Service as WriterService } from "./writer"
import { Service as BackfillService } from "./backfill"

export type SearchHit = {
  part_id: string
  session_id: string
  message_id: string
  project_id: string
  kind: Kind
  tool_name: string | null
  snippet: string
  score: number
  time_created: number
}

export type MessagePart = {
  part_id: string
  type: string
  role: "user" | "assistant"
  tool_name: string | null
  text: string
}

export type MessageContext = {
  message_id: string
  matched: boolean
  time_created: number
  parts: MessagePart[]
}

export type PartAttachment = {
  id: string
  mime: string
  url: string
  filename?: string
}

export type PartDetail = {
  part_id: string
  type: string
  role: "user" | "assistant"
  tool_name: string | null
  text: string
  offset: number
  next_offset: number
  total_length: number
  has_more: boolean
  attachments: PartAttachment[]
}

// Every folder without git has the one project id "global", so the id alone let a "project" search answer with the
// talk of any other such folder. Memory splits them by folder the same way
// (session/checkpoint-paths.ts projectMemoryKey); MiMo v0.1.11 history/service.ts filters by id only.
const sharedDirectory = (instance: { directory: string; project: { id: string } }) =>
  instance.project.id === ProjectID.global ? instance.directory : undefined

export interface Interface {
  readonly get: (input: {
    part_id: string
    offset?: number
    length?: number
  }) => Effect.Effect<PartDetail | undefined>

  readonly search: (input: {
    query: string
    scope?: "project" | "global"
    session_id?: string
    kind?: Kind | Kind[]
    tool_name?: string
    time_after?: number
    time_before?: number
    limit?: number
    /** The running turn: its own request and calls are no history of the caller. */
    current?: { session_id: string; since: number }
  }) => Effect.Effect<SearchHit[]>

  // Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive tiers.
  // Catalogue hits (archived sessions whose title, topics or directory match) and,
  // with deep, full-text hits inside the archived month files.
  readonly searchArchive: (input: {
    query: string
    scope?: "project" | "global"
    session_id?: string
    time_after?: number
    time_before?: number
    limit?: number
    deep?: boolean
  }) => Effect.Effect<{ catalog: ColdStorage.CatalogHit[]; deep: SearchHit[]; unread: string[] }>

  readonly around: (input: {
    message_id: string
    before?: number
    after?: number
  }) => Effect.Effect<{ session_id: string; messages: MessageContext[] }>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/History") {}

const HARD_CAP = 50

type Row = {
  part_id: string
  session_id: string
  message_id: string
  project_id: string
  kind: string
  tool_name: string | null
  snippet: string
  score: number
  time_created: number
}

type PartData = {
  type: string
  text?: string
  tool?: string
  mime?: string
  url?: string
  filename?: string
  source?: unknown
  state?: {
    input?: unknown
    output?: unknown
    error?: string
    attachments?: { mime: string; url: string; filename?: string }[]
  }
}

const DEFAULT_GET_LENGTH = 4000
const MAX_GET_LENGTH = 8000

function partText(data: PartData) {
  if (data.type === "text" || data.type === "reasoning") return data.text ?? ""
  if (data.type === "tool")
    return `tool: ${data.tool ?? ""}\ninput: ${JSON.stringify(data.state?.input ?? {})}\noutput: ${JSON.stringify(data.state?.output ?? "")}\nerror: ${data.state?.error ?? ""}`
  if (data.type === "file")
    return JSON.stringify({
      type: data.type,
      filename: data.filename,
      mime: data.mime,
      url: data.url && !/^data:/i.test(data.url) ? data.url : undefined,
      source: data.source,
    })
  return JSON.stringify(data)
}

function partAttachments(data: PartData) {
  const out: PartAttachment[] = []
  if (data.type === "file" && data.url)
    out.push({ id: "file:0", mime: data.mime ?? "application/octet-stream", url: data.url, filename: data.filename })
  data.state?.attachments?.forEach((a, i) =>
    out.push({ id: `tool:${i}`, mime: a.mime, url: a.url, filename: a.filename }),
  )
  return out
}

function sliceText(text: string, offsetInput?: number, lengthInput?: number) {
  const length = Math.min(Math.max(Math.trunc(lengthInput ?? DEFAULT_GET_LENGTH), 1), MAX_GET_LENGTH)
  const requested = Math.min(Math.max(Math.trunc(offsetInput ?? 0), 0), text.length)
  const splitsPair = (i: number) =>
    i > 0 &&
    i < text.length &&
    text.charCodeAt(i) >= 0xdc00 &&
    text.charCodeAt(i) <= 0xdfff &&
    text.charCodeAt(i - 1) >= 0xd800 &&
    text.charCodeAt(i - 1) <= 0xdbff
  const offset = splitsPair(requested) ? requested - 1 : requested
  let end = Math.min(text.length, offset + length)
  if (splitsPair(end)) end = end === offset + 1 ? end + 1 : end - 1
  return {
    text: text.slice(offset, end),
    offset,
    next_offset: end,
    total_length: text.length,
    has_more: end < text.length,
  }
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const get = Effect.fn("History.get")(function* (input: Parameters<Interface["get"]>[0]) {
      // Fork addition: a history hit in a cold session restores it before the part is read.
      yield* Effect.promise(() => ColdStorage.ensureHotForPartAsync(Database.Path, input.part_id))
      const row = Database.use((db) =>
        db
          .select({ message_id: PartTable.message_id, data: PartTable.data })
          .from(PartTable)
          .where(eq(PartTable.id, input.part_id as PartID))
          .get(),
      )
      if (!row) return undefined
      const message = Database.use((db) =>
        db
          .select({ data: MessageTable.data })
          .from(MessageTable)
          .where(eq(MessageTable.id, row.message_id))
          .get(),
      )
      const data = row.data as PartData
      const role: "user" | "assistant" =
        (message?.data as { role?: "user" | "assistant" })?.role === "user" ? "user" : "assistant"
      return {
        part_id: input.part_id,
        type: data.type,
        role,
        tool_name: data.type === "tool" ? (data.tool ?? null) : null,
        ...sliceText(partText(data), input.offset, input.length),
        attachments: partAttachments(data),
      }
    })

    const search = Effect.fn("History.search")(function* (input: Parameters<Interface["search"]>[0]) {
      const ftsQuery = buildFtsQuery(input.query)
      if (!ftsQuery) return []

      const limit = Math.min(input.limit ?? 10, HARD_CAP)
      const conditions: string[] = []
      const params: (string | number)[] = []

      const scope = input.scope ?? "project"
      if (scope === "project") {
        const instance = yield* InstanceRef
        if (!instance)
          throw new Error("History.search: instance required for project scope - use scope=global for cross-project search")
        conditions.push("history_fts.project_id = ?")
        params.push(instance.project.id)
        const directory = sharedDirectory(instance)
        if (directory !== undefined) {
          conditions.push("EXISTS (SELECT 1 FROM session WHERE session.id = history_fts.session_id AND rtrim(session.directory, '/') = rtrim(?, '/'))")
          params.push(directory)
        }
      }

      if (input.session_id) {
        conditions.push("history_fts.session_id = ?")
        params.push(input.session_id)
      }
      if (input.kind) {
        const kinds = Array.isArray(input.kind) ? input.kind : [input.kind]
        conditions.push(`history_fts.kind IN (${kinds.map(() => "?").join(",")})`)
        for (const k of kinds) params.push(k)
      }
      if (input.tool_name) {
        conditions.push("history_fts.tool_name = ?")
        params.push(input.tool_name)
      }
      if (input.time_after !== undefined) {
        conditions.push("history_fts.time_created >= ?")
        params.push(input.time_after)
      }
      if (input.time_before !== undefined) {
        conditions.push("history_fts.time_created <= ?")
        params.push(input.time_before)
      }

      // Hordecode D3: hidden checkpoint-writer child sessions repeat the parent's content, so their
      // rows are left out (4 of 10 hits measured); MiMo v0.1.16 history/service.ts has no such filter.
      conditions.push(
        "NOT EXISTS (SELECT 1 FROM session WHERE session.id = history_fts.session_id AND session.parent_id IS NOT NULL AND session.title LIKE 'checkpoint-writer: %')",
      )
      // Hordecode-own: a search found the words of its own request and of earlier searches and
      // was read as an answer. The running turn is left out, and so are search calls unless a tool is asked for.
      if (input.current) {
        conditions.push("NOT (history_fts.session_id = ? AND history_fts.time_created >= ?)")
        params.push(input.current.session_id, input.current.since)
      }
      if (!input.tool_name) conditions.push("(history_fts.tool_name IS NULL OR history_fts.tool_name <> 'history')")
      const whereClause = conditions.length > 0 ? `AND ${conditions.join(" AND ")}` : ""
      // Legacy chunk rows (`part#N`) may remain until the rebuild completes.
      // Over-fetch so one part cannot fill LIMIT before dedupe (MiMo 0.1.16
      // history/service.ts:114-121).
      const fetchLimit = Math.min(limit * 24, HARD_CAP * 24)
      const sqlText = `
        SELECT history_fts.part_id, history_fts.session_id, history_fts.message_id,
               history_fts.project_id, history_fts.kind, history_fts.tool_name,
               history_fts.time_created,
               snippet(history_fts_idx, 0, '', '', '...', 32) AS snippet,
               bm25(history_fts_idx) AS score
        FROM history_fts_idx
        CROSS JOIN history_fts ON history_fts.rowid = history_fts_idx.rowid
        WHERE history_fts_idx MATCH ?
        ${whereClause}
        ORDER BY score
        LIMIT ?
      `
      const searchStart = performance.now()
      const rows = Database.Client().$client.query(sqlText).all(ftsQuery, ...params, fetchLimit) as Row[]
      // Fork addition: feeds the archive trigger (history search p95).
      HistoryLatency.record(performance.now() - searchStart)
      const seen = new Set<string>()
      const hits: SearchHit[] = []
      for (const r of rows) {
        const partId = basePartId(r.part_id)
        if (seen.has(partId)) continue
        seen.add(partId)
        hits.push({
          part_id: partId,
          session_id: r.session_id,
          message_id: r.message_id,
          project_id: r.project_id,
          kind: r.kind as Kind,
          tool_name: r.tool_name,
          snippet: r.snippet,
          score: -r.score,
          time_created: r.time_created,
        })
        if (hits.length >= limit) break
      }
      return hits
    })

    const searchArchive = Effect.fn("History.searchArchive")(function* (input: Parameters<Interface["searchArchive"]>[0]) {
      const ftsQuery = buildFtsQuery(input.query)
      if (!ftsQuery) return { catalog: [], deep: [], unread: [] }
      const limit = Math.min(input.limit ?? 10, HARD_CAP)
      let projectID: string | undefined
      let directory: string | undefined
      if ((input.scope ?? "project") === "project") {
        const instance = yield* InstanceRef
        if (!instance)
          throw new Error("History.searchArchive: instance required for project scope - use scope=global for cross-project search")
        projectID = instance.project.id
        directory = sharedDirectory(instance)
      }
      const catalog = ColdStorage.searchCatalog(Database.Path, ftsQuery, { projectID, directory, limit: Math.min(limit, 10) })
      if (!input.deep) return { catalog, deep: [], unread: [] }
      const unread: string[] = []
      const deep = yield* Effect.promise(() =>
        ColdStorage.searchDeep(Database.Path, ftsQuery, {
          projectID,
          directory,
          sessionID: input.session_id,
          timeAfter: input.time_after,
          timeBefore: input.time_before,
          limit,
          onUnread: (file) => unread.push(file),
        }),
      )
      return {
        catalog,
        unread,
        deep: deep.map((hit) => ({
          part_id: hit.part_id,
          session_id: hit.session_id,
          message_id: hit.message_id,
          project_id: hit.project_id,
          kind: hit.kind as Kind,
          tool_name: hit.tool_name,
          snippet: hit.snippet,
          score: hit.score,
          time_created: hit.time_created,
        })),
      }
    })

    const around = Effect.fn("History.around")(function* (input: Parameters<Interface["around"]>[0]) {
      const before = input.before ?? 5
      const after = input.after ?? 5
      const anchor = Database.use((db) =>
        db
          .select({
            id: MessageTable.id,
            session_id: MessageTable.session_id,
            time_created: MessageTable.time_created,
          })
          .from(MessageTable)
          .where(eq(MessageTable.id, input.message_id as MessageID))
          .get(),
      )
      if (!anchor) return { session_id: "", messages: [] }
      // Fork addition: the parts of an archived session come back before they are read.
      yield* Effect.promise(() => ColdStorage.ensureHotAsync(Database.Path, anchor.session_id))

      const beforeRows = Database.use((db) =>
        db
          .select()
          .from(MessageTable)
          .where(
            and(
              eq(MessageTable.session_id, anchor.session_id),
              sql`(${MessageTable.time_created} < ${anchor.time_created} OR (${MessageTable.time_created} = ${anchor.time_created} AND ${MessageTable.id} <= ${anchor.id}))`,
            ),
          )
          .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
          .limit(before + 1)
          .all(),
      )
      const afterRows = Database.use((db) =>
        db
          .select()
          .from(MessageTable)
          .where(
            and(
              eq(MessageTable.session_id, anchor.session_id),
              sql`(${MessageTable.time_created} > ${anchor.time_created} OR (${MessageTable.time_created} = ${anchor.time_created} AND ${MessageTable.id} > ${anchor.id}))`,
            ),
          )
          .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
          .limit(after)
          .all(),
      )

      const messages = [...beforeRows.reverse(), ...afterRows]
      if (messages.length === 0) return { session_id: anchor.session_id, messages: [] }
      const parts = Database.use((db) =>
        db
          .select()
          .from(PartTable)
          .where(
            and(
              eq(PartTable.session_id, anchor.session_id),
              sql`${PartTable.message_id} IN (${sql.join(
                messages.map((m) => sql`${m.id}`),
                sql`, `,
              )})`,
            ),
          )
          .orderBy(asc(PartTable.message_id), asc(PartTable.id))
          .all(),
      )

      const byMessage = new Map<string, typeof parts>()
      for (const p of parts) {
        const list = byMessage.get(p.message_id) ?? []
        list.push(p)
        byMessage.set(p.message_id, list)
      }

      const out: MessageContext[] = messages.map((m) => {
        const role: "user" | "assistant" =
          (m.data as { role?: "user" | "assistant" })?.role === "user" ? "user" : "assistant"
        const partsHere = (byMessage.get(m.id) ?? []).map((p) => {
          const d = p.data as {
            type: string
            text?: string
            tool?: string
            state?: { input?: unknown; output?: unknown; error?: string }
          }
          const text =
            d.type === "text" || d.type === "reasoning"
              ? (d.text ?? "")
              : d.type === "tool"
                ? `tool: ${d.tool ?? ""}\ninput: ${JSON.stringify(d.state?.input ?? {})}\n${d.state?.error ? `error: ${d.state.error}` : `output: ${JSON.stringify(d.state?.output ?? "")}`}`
                : `[${d.type}]`
          return {
            part_id: p.id,
            type: d.type,
            role,
            tool_name: d.type === "tool" ? (d.tool ?? null) : null,
            text,
          }
        })
        return {
          message_id: m.id,
          matched: m.id === input.message_id,
          time_created: m.time_created,
          parts: partsHere,
        }
      })

      return { session_id: anchor.session_id, messages: out }
    })

    return Service.of({ search, searchArchive, around, get })
  }),
)
