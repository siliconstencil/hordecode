import { Effect, Schema } from "effect"
import * as Tool from "./tool"
// FORK_DELTA: MEMPORT note, port of MiMo v0.1.16 packages/cli/src/tool/memory.checkpoint.txt.
// The indexed-checkpoint text lives in memory.txt so the model sees it; a comment in the
// .txt would pollute the tool description.
import DESCRIPTION from "./memory.txt"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { assertDreamScopeTarget, currentProjectKey, dreamMemoryScope } from "./memory-scope"
import { dreamMemoryPathAllowed } from "@opencode-ai/core/tool/memory-path-guard"

export const Parameters = Schema.Struct({
  operation: Schema.optional(Schema.Literals(["search"])).annotate({
    description: "Memory operation to perform",
  }),
  query: Schema.String.annotate({ description: "Search query (BM25 over markdown bodies)" }),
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

export function hitMetadata(hits: readonly MemoryHit[]) {
  return {
    hits: hits.map((hit) => ({
      id: hit.id,
      path: hit.path,
      scope: hit.scope,
      scope_id: hit.scope_id,
      type: hit.type,
      score: hit.score,
    })),
  }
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
          const recall = (memory as unknown as { recall?: typeof memory.search }).recall ?? memory.search
          const found = yield* recall({
            query: input.query,
            scope: input.scope,
            scope_id: input.scope_id,
            defaultProjectId: yield* currentProjectKey(ctx.sessionID, sessions),
            type: input.type,
            limit: input.limit,
          })
          // A dream run sees its own scope only: another directory's project
          // memory or session checkpoint is filtered out of the result.
          const results = scope
            ? found.filter((row) => dreamMemoryPathAllowed({ target: row.path, mode: "read", scope }))
            : found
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
              ].join("\n"),
              metadata: hitMetadata([]),
            }
          }
          const lines = [
            `Found ${results.length} match${results.length === 1 ? "" : "es"} (BM25-ranked, best first).`,
            `A hit here is authoritative — use it even if a parallel/sibling query returned nothing.`,
            `If you need the FULL body (snippets are truncated), Read the path.`,
            `If you need an EXACT literal (a connection string, port, token, full command line, path) and the snippet/body only paraphrases or partially shows it, the curated memory may have dropped the precise form — query the history tool for the original message, which holds it verbatim.`,
            ``,
          ]
          for (const r of results) {
            lines.push(`### ${r.path}`)
            lines.push(
              `Scope: ${r.scope}${r.scope_id ? `/${r.scope_id}` : ""}, Type: ${r.type}, Score: ${r.score.toFixed(3)}`,
            )
            lines.push(r.snippet)
            lines.push("")
          }
          return {
            title: `memory: ${input.query}`,
            output: lines.join("\n"),
            metadata: hitMetadata(results),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
