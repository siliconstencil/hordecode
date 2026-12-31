// The /goal judge call. Same path as the conversation (LLM.stream), like the max-mode judge and the advisor: headers,
// plugins, message repair, provider options and stream timeouts are those of a chat request. MiMo 0.1.12
// session/goal.ts:130-236 calls generateObject on a raw model; that second path failed on settings and providers the
// conversation works with, so the verdict is asked for as text and parsed here.
import { Cause, Duration, Effect, Schedule } from "effect"
import * as Stream from "effect/Stream"
import { Usage, type LLMEvent } from "@opencode-ai/llm"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Goal } from "@opencode-ai/core/session/goal"
import type { LLM } from "./llm"
import * as MessageV2 from "./message-v2"
import { SessionRetry } from "./retry"
import { errorMessage } from "./advisor/run"

// The judge reads the whole transcript, so it gets more time than the advisor (60 s). Retries are inside this limit.
export const GOAL_JUDGE_TIMEOUT = Duration.minutes(3)
const retries = Schedule.exponential("500 millis", 2).pipe(Schedule.both(Schedule.recurs(2)))

/**
 * The verdict in a reply that may be wrapped in prose or a code fence; undefined when there is none. Judges quote the
 * transcript in the reason and forget to escape it, so a broken object is still read when it says one thing only.
 */
export function parseVerdict(reply: string): Goal.Verdict | undefined {
  const start = reply.search(/\{\s*"(ok|impossible|reason)"/)
  if (start === -1) return undefined
  const body = reply.slice(start, reply.lastIndexOf("}") + 1)
  try {
    const parsed = Goal.Verdict.safeParse(JSON.parse(body))
    if (parsed.success) return parsed.data
  } catch {
    // read field by field below
  }
  const answers = new Set(Array.from(body.matchAll(/"ok"\s*:\s*(true|false)\b/g), (match) => match[1]))
  const reason = body.match(/"reason"\s*:\s*"([\s\S]*)"/)?.[1]
  if (answers.size !== 1 || !reason) return undefined
  return {
    ok: answers.has("true"),
    ...(/"impossible"\s*:\s*true\b/.test(body) ? { impossible: true } : {}),
    reason,
  }
}

// Every attempt is paid, a retried one included.
function addUsage(total: Usage | undefined, next: Usage | undefined) {
  if (!total || !next) return next ?? total
  const sum = (key: Exclude<keyof Usage, "providerMetadata" | "visibleOutputTokens">) => {
    if (total[key] === undefined && next[key] === undefined) return undefined
    return (total[key] ?? 0) + (next[key] ?? 0)
  }
  return Usage.from({
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    nonCachedInputTokens: sum("nonCachedInputTokens"),
    cacheReadInputTokens: sum("cacheReadInputTokens"),
    cacheWriteInputTokens: sum("cacheWriteInputTokens"),
    reasoningTokens: sum("reasoningTokens"),
    totalTokens: sum("totalTokens"),
    providerMetadata: next.providerMetadata,
  })
}

export const judgeGoal = (input: {
  llm: LLM.Interface
  model: LLM.StreamInput["model"]
  user: LLM.StreamInput["user"]
  agent: LLM.StreamInput["agent"]
  sessionID: string
  condition: string
  messages: SessionV1.WithParts[]
  timeout?: Duration.Input
}): Effect.Effect<Goal.Judgement & { usage?: Usage }> => {
  let usage: Usage | undefined
  return Effect.gen(function* () {
    const conversation = yield* MessageV2.toModelMessagesEffect(input.messages, input.model)
    const ask = Effect.suspend(() => {
      let out = ""
      const stream = input.llm.stream({
        user: input.user,
        sessionID: input.sessionID,
        model: input.model,
        agent: input.agent,
        // prebuiltSystem: the judge must not read the working agent's own instructions first.
        system: [],
        prebuiltSystem: [Goal.JUDGE_SYSTEM],
        messages: [...conversation, { role: "user" as const, content: Goal.judgeUser(input.condition) }],
        tools: {},
        // Same rule as the max-mode judge: meta only supports "auto".
        toolChoice: input.model.providerID === "meta" ? undefined : ("none" as const),
      } as unknown as LLM.StreamInput)
      return Stream.runForEach(stream, (event: LLMEvent) => {
        if (event.type === "text-delta") out += event.text
        else if (event.type === "step-finish") usage = addUsage(usage, event.usage)
        else if (event.type === "provider-error") return Effect.fail(new Error(event.message))
        return Effect.void
      }).pipe(Effect.map(() => out))
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => Effect.fail(Cause.squash(cause)),
      ),
      Effect.retry({ while: SessionRetry.isRetryableTransientError, schedule: retries }),
    )
    // One more try: a model that answered as the working agent usually gives the verdict the second time.
    for (const attempt of [1, 2]) {
      const reply = yield* ask
      const verdict = parseVerdict(reply)
      if (verdict) return { verdict, usage }
      yield* Effect.logWarning("goal judge gave no readable verdict", {
        "session.id": input.sessionID,
        attempt,
        reply: reply.slice(0, 300),
      })
    }
    return { failed: "the judge gave no readable verdict", usage }
  }).pipe(
    Effect.timeout(input.timeout ?? GOAL_JUDGE_TIMEOUT),
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      return Effect.succeed({ failed: errorMessage(Cause.squash(cause)).slice(0, 200), usage })
    }),
  )
}
