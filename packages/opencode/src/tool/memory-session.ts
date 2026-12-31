import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { dreamMemoryScope, sessionChain } from "./memory-scope"
import { dreamMemoryScopeRefusal } from "@opencode-ai/core/tool/memory-path-guard"

export const Parameters = Schema.Struct({
  thread_id: Schema.optional(Schema.String).annotate({ description: "Thread/session id" }),
  summary: Schema.String.annotate({ description: "Session summary" }),
  decisions: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({ description: "Decisions made" }),
  problems: Schema.optional(Schema.mutable(Schema.Array(Schema.Unknown))).annotate({ description: "Problems and solutions" }),
  next_steps: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({ description: "Next steps" }),
  checkpoint_ref: Schema.optional(Schema.String).annotate({ description: "Checkpoint reference" }),
})

export const MemorySessionTool = Tool.define(
  "memory_session",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const sessions = yield* Session.Service
    return {
      description: "Record a session episode: summary + decisions + problems + next_steps. Stored in memory_episodes; only summary, decisions, and next_steps are searchable via `memory` with scope=episodic. An omitted thread_id uses the root session of the caller's parent chain.",
      parameters: Parameters,
      execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const scope = yield* dreamMemoryScope(ctx.agent)
          // An episodic row is not the run's project memory.
          if (scope)
            throw new Error(
              dreamMemoryScopeRefusal({
                agentName: ctx.agent,
                mode: "write",
                scope,
                attempted: "memory_session",
              }),
            )
          const ids = yield* sessionChain(ctx.sessionID, sessions)
          const result = yield* (memory as unknown as { saveSession: (input: unknown) => Effect.Effect<{ id: number }> }).saveSession({
            thread_id: input.thread_id ?? ids.at(-1),
            summary: input.summary,
            decisions: input.decisions as string[] | undefined,
            problems: input.problems as object[] | undefined,
            next_steps: input.next_steps as string[] | undefined,
            checkpoint_ref: input.checkpoint_ref,
          })
          return {
            title: `memory_session: ${result.id}`,
            output: `Saved episodic memory ${result.id}: ${input.summary.slice(0, 200)}`,
            metadata: { id: result.id },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
