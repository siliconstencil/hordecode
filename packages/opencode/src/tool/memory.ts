import { Effect, Schema } from "effect"
import * as Tool from "./tool"
// FORK_DELTA: MEMPORT note, port of MiMo v0.1.16 packages/cli/src/tool/memory.checkpoint.txt.
import DESCRIPTION from "./memory.txt"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { assertDreamScopeTarget, currentProjectScope, dreamMemoryScope } from "./memory-scope"
import { dreamMemoryPathAllowed } from "@opencode-ai/core/tool/memory-path-guard"
import { ColdStorage } from "@opencode-ai/core/database/cold"
import { Database } from "@opencode-ai/core/database/database"
import { buildFtsQuery } from "@opencode-ai/core/history/fts-query"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive tiers.
// Archived sessions whose catalogue entry (title, first prompt, tools, files) matches,
// so a memory search also points at raw history that left the live database.
function archiveLines(query: string, projectID: string | undefined) {
  const fts = buildFtsQuery(query)
  if (!fts) return []
  const hits = ColdStorage.searchCatalog(Database.path(), fts, { projectID, limit: 3 })
  if (hits.length === 0) return []
  return [
    `Archived sessions matching (catalogue, ${hits.length}); search inside them with history search archive=true:`,
    ...hits.map((hit) => {
      const month = hit.time_to ? new Date(hit.time_to).toISOString().slice(0, 7) : "?"
      return `- ${hit.session_id} "${hit.title}" ${month}, ${hit.part_rows} parts`
    }),
    ``,
  ]
}

export const Parameters = Schema.Struct({
  operation: Schema.optional(Schema.Literals(["search"])).annotate({
    description: "Memory operation to perform",
  }),
  query: Schema.String.annotate({ description: "Search query (hybrid: BM25 plus semantic/RRF when embeddings are enabled)" }),
  scope: Schema.optional(Schema.Literals(["global", "projects", "sessions", "cc", "episodic"])).annotate({
    description: "Filter by memory scope; when omitted, searches the current project and global memory",
  }),
  scope_id: Schema.optional(Schema.String).annotate({
    description: "Filter by scope id (e.g., session id, task id, project id hash)",
  }),
  type: Schema.optional(Schema.String).annotate({
    description: "Filter by memory type (pinned, snapshot, learning, progress, free, ...)",
  }),
  limit: Schema.optional(Schema.Number).annotate({
    description: "Max results (default 10)",
  }),
})

export type MemoryHit = {
  id: number
  path: string
  scope: string
  scope_id: string
  type: string
  score: number
}

// MiMo 0.1.12 packages/opencode/src/tool/memory.ts:53 labels every
// search BM25. Hordecode also runs hybrid RRF, so the label follows the mode
// the service reported and metadata records that mode, the count and each rank.
export function hitMetadata(hits: readonly MemoryHit[]) {
  return {
    hits: hits.map((hit, index) => ({
      id: hit.id,
      score: hit.score,
      rank: index + 1,
    })),
  }
}

function modeLabel(mode: "bm25" | "hybrid") {
  return mode === "hybrid" ? "hybrid-ranked" : "BM25-ranked, best first"
}

export const MemoryTool = Tool.define(
  "memory",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const sessions = yield* Session.Service
    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const scope = yield* dreamMemoryScope(ctx.agent)
          if (scope)
            assertDreamScopeTarget({
              agent: ctx.agent,
              scope,
              requested: { scope: input.scope, scope_id: input.scope_id },
            })
          const current = yield* currentProjectScope(ctx.sessionID, sessions)
          const found = yield* memory.searchWithMode({
            query: input.query,
            scope: input.scope,
            scope_id: input.scope_id,
            defaultProjectId: current.key,
            defaultSessionProject: { projectID: current.projectID, directory: current.directory },
            type: input.type,
            limit: input.limit,
          })
          // A dream run sees its own scope only: another directory's project
          // memory or session checkpoint is filtered out of the result.
          const results = scope
            ? found.hits.filter((row) => dreamMemoryPathAllowed({ target: row.path, mode: "read", scope }))
            : found.hits
          const archived = scope ? [] : archiveLines(input.query, current.projectID)
          if (results.length === 0) {
            return {
              title: `memory: ${input.query}`,
              output: [
                `No matches for "${input.query}".`,
                ``,
                `0 results does NOT mean it was never recorded. Escalate before giving up:`,
                `1. Retry with FEWER / more distinctive terms — queries are OR-joined and`,
                `   ranked, so 1-2 rare words (an exact ID, function name, flag) beat a long`,
                `   descriptive phrase. Drop generic words ("config", "params", "database").`,
                `2. For a LITERAL string the tokenizer splits (URLs like postgres://…, ports`,
                `   like 5433, paths) — Grep the memory dir directly; FTS can't see it.`,
                `3. For VERBATIM recall of something a summary may have glossed over (exact`,
                `   command, the user's precise wording) — use the history tool (raw`,
                `   conversation), which keeps original messages.`,
                `Widen scope progressively: session → project → global → history.`,
                ...(archived.length ? [``, ...archived] : []),
              ].join("\n"),
              metadata: { mode: found.mode, count: 0, ...hitMetadata([]) },
            }
          }
          const lines = [
            `Found ${results.length} match${results.length === 1 ? "" : "es"} (${modeLabel(found.mode)}).`,
            // Hordecode-own: on a weak search, replace the MiMo 0.1.12 packages/opencode/src/tool/memory.ts:62 "authoritative"
            // line with a caution; hits stay listed.
            found.lowConfidence
              ? `Low confidence: the query words barely appear in the best hit and its meaning match is weak. These may not answer the question; verify before relying on them, and widen with the history tool or Grep.`
              : `A hit here is authoritative — use it even if a parallel/sibling query returned nothing. When two hits disagree, the one updated more recently wins.`,
            `If you need the FULL body (long bodies are truncated; short ones come whole), Read the path.`,
            `If you need an EXACT literal (a connection string, port, token, full command line, path) and the snippet/body only paraphrases or partially shows it, the curated memory may have dropped the precise form — query the history tool for the original message, which holds it verbatim.`,
            ``,
          ]
          for (const r of results) {
            lines.push(`### ${r.path}`)
            lines.push(
              // Hordecode-own: the row id (memory_update / memory_forget take it) leads the hit line; ~10 bytes per hit.
              // Hordecode-own: the update age lets the agent tell current notes from old
              // ones; ~14 bytes per hit.
              `ID: ${r.id}, Scope: ${r.scope}${r.scope_id ? `/${r.scope_id}` : ""}, Type: ${r.type}, Score: ${r.score.toFixed(3)}, Updated: ${ageLabel(r.last_indexed_at)}`,
            )
            lines.push(r.snippet)
            lines.push("")
          }
          lines.push(...archived)
          return {
            title: `memory: ${input.query}`,
            output: lines.join("\n"),
            metadata: {
              mode: found.mode,
              count: results.length,
              ...(found.lowConfidence ? { lowConfidence: true } : {}),
              ...hitMetadata(results),
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)

// Hordecode-own: compact age of a memory row ("today", "3d ago", "5mo ago").
export function ageLabel(time: number | undefined, now = Date.now()) {
  if (!time) return "unknown"
  const days = Math.floor((now - time) / 86_400_000)
  if (days < 1) return "today"
  if (days < 60) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}
