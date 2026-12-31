import { Effect, Schema } from "effect"
import { History } from "@opencode-ai/core/history"
import DESCRIPTION from "./history.txt"
import * as Tool from "./tool"
import * as Truncate from "./truncate"
import { Agent } from "../agent/agent"
import type { Kind } from "@opencode-ai/core/history/extract"

const AROUND_MAX_BYTES = 20 * 1024

// Hordecode: times in the output are local with the UTC offset, the cron notice format
// (packages/cron/src/scheduler.ts localTime) plus seconds, so the expanded TUI row matches the rest of
// the TUI and the model still reads an unambiguous instant. Upstream opencode 1.19.6 has no history tool.
export function localStamp(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0")
  const off = -d.getTimezoneOffset()
  const zone = `${off >= 0 ? "+" : "-"}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${zone}`
}

export const Parameters = Schema.Struct({
  operation: Schema.String.annotate({
    description: "search: FTS BM25; around: pull message context; get: read one part by id",
  }),
  query: Schema.optional(Schema.String).annotate({
    description: "FTS query (BM25 over text/tool bodies). Required for operation=search.",
  }),
  scope: Schema.optional(Schema.String).annotate({ description: "Default project." }),
  session_id: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Array(Schema.String)),
  tool_name: Schema.optional(Schema.String).annotate({
    description: "Filter to a specific tool (e.g. Bash, Read)",
  }),
  time_after: Schema.optional(Schema.Number).annotate({ description: "Unix ms" }),
  time_before: Schema.optional(Schema.Number),
  limit: Schema.optional(Schema.Number).annotate({ description: "Max 50, default 10" }),
  archive: Schema.optional(Schema.Boolean).annotate({
    description: "search=true also searches inside archived (cold or sealed) months; slower",
  }),
  message_id: Schema.optional(Schema.String).annotate({
    description: "Anchor message id. Required for operation=around.",
  }),
  before: Schema.optional(Schema.Number).annotate({ description: "Default 5" }),
  after: Schema.optional(Schema.Number).annotate({ description: "Default 5" }),
  part_id: Schema.optional(Schema.String).annotate({
    description: "Part id to read. Required for operation=get.",
  }),
  offset: Schema.optional(Schema.Number).annotate({
    description: "UTF-16 cursor into the part text; use next_offset from the previous page",
  }),
  length: Schema.optional(Schema.Number).annotate({ description: "Default 4000, max 8000" }),
})

export const HistoryTool = Tool.define<typeof Parameters, { count?: number; truncated?: boolean; outputPath?: string }, History.Service | Truncate.Service | Agent.Service>(
  "history",
  Effect.gen(function* () {
    const history = yield* History.Service
    const truncate = yield* Truncate.Service
    const agents = yield* Agent.Service
    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (args: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          if (args.operation === "search") {
            if (!args.query) {
              return {
                title: "History search: missing query",
                output: "operation=search requires a `query` argument.",
                metadata: { count: 0 },
              }
            }
            const asked = ctx.messages.findLast((message) => message.info.role === "user")?.info.time.created
            const hits = yield* history.search({
              query: args.query,
              ...(asked === undefined ? {} : { current: { session_id: ctx.sessionID, since: asked } }),
              scope: args.scope as "project" | "global" | undefined,
              session_id: args.session_id,
              kind: args.kind as Kind[] | undefined,
              tool_name: args.tool_name,
              time_after: args.time_after,
              time_before: args.time_before,
              limit: args.limit,
            })
            // Fork addition: upstream opencode v1.19.6 has no archive tiers. The catalogue
            // (small, always hot) is searched on every call; month files only with archive=true.
            const archived = yield* history
              .searchArchive({
                query: args.query,
                scope: args.scope as "project" | "global" | undefined,
                session_id: args.session_id,
                time_after: args.time_after,
                time_before: args.time_before,
                limit: args.limit,
                deep: args.archive === true,
              })
              .pipe(Effect.catchCause(() => Effect.succeed({ catalog: [], deep: [], unread: ["the archive"] })))
            const all = [...hits, ...archived.deep]
            // "0 matches" from a file that could not be read is not an answer.
            const unread = archived.unread.length
              ? `Not searched, could not be read: ${archived.unread.join(", ")}. A match there is not shown.`
              : ""
            if (all.length === 0 && archived.catalog.length === 0) {
              return {
                title: "History search: 0 matches",
                output: `0 matches for "${args.query}". Try memory search if you haven't, or broaden the query.${args.archive ? "" : " Pass archive=true to search archived months too."}${unread ? ` ${unread}` : ""}`,
                metadata: { count: 0 },
              }
            }
            const lines = [`Found ${all.length} match${all.length === 1 ? "" : "es"}:`, ""]
            for (const h of hits) {
              const kindLabel = h.tool_name ? `${h.kind} . ${h.tool_name}` : h.kind
              lines.push(`### ${h.session_id} ${h.message_id}  (${kindLabel})`)
              lines.push(`Time: ${localStamp(h.time_created)}, Score: ${h.score.toFixed(3)}`)
              lines.push(h.snippet)
              lines.push("")
            }
            for (const h of archived.deep) {
              const kindLabel = h.tool_name ? `${h.kind} . ${h.tool_name}` : h.kind
              lines.push(`### ${h.session_id} ${h.message_id}  (${kindLabel}, archived)`)
              lines.push(`Time: ${localStamp(h.time_created)}, Score: ${h.score.toFixed(3)}`)
              lines.push(h.snippet)
              lines.push("")
            }
            if (archived.catalog.length > 0) {
              lines.push(`Archived sessions matching (catalogue, ${archived.catalog.length}):`)
              for (const c of archived.catalog) {
                const month = c.time_to ? localStamp(c.time_to).slice(0, 7) : "?"
                lines.push(`- ${c.session_id} "${c.title}" ${month}, ${c.part_rows} parts${c.sealed ? ", sealed" : ""}`)
                const topic = c.topics.split("\n")[0]
                if (topic) lines.push(`  ${topic.slice(0, 160)}`)
              }
              lines.push(
                args.archive
                  ? "Use around with a message id above, or open the session, to restore it."
                  : "Pass archive=true to search inside them; around or opening a session restores it.",
              )
            }
            if (unread) lines.push(unread)
            return {
              title: `History search: ${all.length} match${all.length === 1 ? "" : "es"}${archived.catalog.length ? `, ${archived.catalog.length} archived` : ""}`,
              output: lines.join("\n"),
              metadata: { count: all.length },
            }
          }

          if (args.operation === "get") {
            if (!args.part_id) {
              return {
                title: "History get: missing part_id",
                output: "operation=get requires a `part_id` argument.",
                metadata: { count: 0 },
              }
            }
            const part = yield* history.get({
              part_id: args.part_id,
              offset: args.offset,
              length: args.length,
            })
            if (!part) {
              return {
                title: "History get: part not found",
                output: `No part with id ${args.part_id}.`,
                metadata: { count: 0 },
              }
            }
            const lines = [
              `Part ${part.part_id} (${part.type}, ${part.role}${part.tool_name ? ` . ${part.tool_name}` : ""})`,
              `offset: ${part.offset}, next_offset: ${part.next_offset}, total_length: ${part.total_length}, has_more: ${part.has_more}`,
              "",
              part.text,
            ]
            if (part.attachments.length > 0) {
              lines.push("")
              lines.push(`Attachments (${part.attachments.length}):`)
              for (const a of part.attachments)
                lines.push(`attachment=${a.id} mime=${a.mime}${a.filename ? ` filename=${a.filename}` : ""}`)
            }
            return {
              title: `History get ${part.part_id}`,
              output: lines.join("\n"),
              metadata: { count: 1, truncated: false },
            }
          }

          if (!args.message_id) {
            return {
              title: "History around: missing message_id",
              output: "operation=around requires a `message_id` argument.",
              metadata: { count: 0 },
            }
          }
          const around = yield* history.around({
            message_id: args.message_id,
            before: args.before,
            after: args.after,
          })
          if (around.messages.length === 0) {
            return {
              title: "History around: anchor not found",
              output: `No message with id ${args.message_id}.`,
              metadata: { count: 0 },
            }
          }
          const lines = [
            `Session ${around.session_id}, ${around.messages.length} messages (anchor ${args.message_id}):`,
            "",
          ]
          for (const m of around.messages) {
            const prefix = m.matched ? ">>>" : "---"
            lines.push(`${prefix} ${m.message_id} (${localStamp(m.time_created)})`)
            for (const p of m.parts) {
              const head = p.tool_name ? `${p.type} (${p.tool_name})` : p.type
              lines.push(`  ${p.role} . ${head}:`)
              lines.push(p.text.split("\n").map((l) => `    ${l}`).join("\n"))
            }
            lines.push("")
          }
          const rawOutput = lines.join("\n")
          const agent = yield* agents.get(ctx.agent)
          const truncated = yield* truncate.output(rawOutput, { maxBytes: AROUND_MAX_BYTES }, agent)
          return {
            title: `History around ${args.message_id}`,
            output: truncated.content,
            metadata: {
              count: around.messages.length,
              truncated: truncated.truncated,
              ...(truncated.truncated && { outputPath: truncated.outputPath }),
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
