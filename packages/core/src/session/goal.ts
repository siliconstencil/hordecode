import { Cause, Effect, Layer, Context } from "effect"
import z from "zod"
import { EffectLogger } from "../effect"
import { Storage } from "../storage"
import { Bus } from "@opencode-ai/bus"
import { BusEvent } from "@opencode-ai/bus/bus-event"
import { SessionID, MessageID, PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import * as Session from "./session"

export type Goal = {
  condition: string
  react: number
}

export const Verdict = z.object({
  ok: z.boolean(),
  impossible: z.boolean().optional(),
  reason: z.string(),
})
export type Verdict = z.infer<typeof Verdict>

export const Event = {
  Updated: BusEvent.define(
    "session.goal",
    z.object({
      sessionID: SessionID.zod,
      goal: z.object({ condition: z.string() }).optional(),
      lastVerdict: Verdict.extend({
        attempt: z.number(),
        messageID: z.string().optional(),
        error: z.boolean().optional(),
      }).optional(),
    }),
  ),
}

export const JUDGE_SYSTEM = `You are evaluating a stop-condition hook in Hordecode. Read the conversation transcript carefully, then judge whether the user-provided condition is satisfied.

Your response must be a JSON object with one of these shapes:
- {"ok": true, "reason": "<quote evidence from the transcript that satisfies the condition>"}
- {"ok": false, "reason": "<quote what is missing or what blocks the condition>"}
- {"ok": false, "impossible": true, "reason": "<explain why the condition can never be satisfied>"}

Always include a "reason" field, quoting specific text from the transcript whenever possible. If the transcript does not contain clear evidence that the condition is satisfied, return {"ok": false, "reason": "insufficient evidence in transcript"}.

Only use {"ok": false, "impossible": true} when the condition is genuinely unachievable in this session -- for example: the condition is self-contradictory, it depends on a resource or capability that is unavailable, or the assistant has explicitly tried, exhausted reasonable approaches, and stated it cannot be done. Apply your own judgment when deciding this -- the assistant claiming the goal is impossible is evidence, not proof; independently confirm the condition is genuinely unachievable rather than deferring to the assistant's self-assessment. Do not use it just because the goal has not been reached yet or because progress is slow. When in doubt, return {"ok": false} without "impossible".`

export const judgeUser = (condition: string) =>
  `Based on the conversation transcript above, has the following stopping condition been satisfied? Answer based on transcript evidence only.

Condition: ${condition}

You are the judge now, not the assistant of the transcript. Reply with the JSON object only, no other text: {"ok": true or false, "impossible": true only if it can never be met, "reason": "..."}. Escape double quotes inside the reason.`

export interface Interface {
  readonly set: (sessionID: SessionID, condition: string) => Effect.Effect<void>
  readonly get: (sessionID: SessionID) => Effect.Effect<Goal | undefined>
  readonly clear: (sessionID: SessionID) => Effect.Effect<void>
  readonly bumpReact: (sessionID: SessionID) => Effect.Effect<number>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionGoal") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const storage = yield* Storage.Service
    const elog = EffectLogger.create({ service: "SessionGoal" })
    const key = (sessionID: SessionID) => ["session_goal", sessionID]
    const fallback = new Map<SessionID, Goal>()

    // A storage outage must not end the turn: keep the goal in memory and warn. The
    // fallback wins over a stale stored row until a write succeeds again.
    const write = (sessionID: SessionID, goal: Goal) =>
      storage.write(key(sessionID), goal).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("goal storage write failed; keeping the goal in memory", { sessionID, error }).pipe(
            Effect.as(false),
          ),
        ),
        Effect.tap((written) =>
          Effect.sync(() => {
            if (written) fallback.delete(sessionID)
            else fallback.set(sessionID, goal)
          }),
        ),
      )

    const read = (sessionID: SessionID) =>
      storage
        .read<Goal>(key(sessionID))
        .pipe(Effect.catch(() => Effect.succeed<Goal | undefined>(undefined)))
        .pipe(Effect.map((stored) => fallback.get(sessionID) ?? stored))

    const set = Effect.fn("SessionGoal.set")(function* (sessionID: SessionID, condition: string) {
      yield* write(sessionID, { condition, react: 0 } satisfies Goal)
      yield* elog.info("goal set", { sessionID, condition })
      yield* bus.publish(Event.Updated, { sessionID, goal: { condition } })
    })

    const get = Effect.fn("SessionGoal.get")(function* (sessionID: SessionID) {
      return yield* read(sessionID)
    })

    const clear = Effect.fn("SessionGoal.clear")(function* (sessionID: SessionID) {
      fallback.delete(sessionID)
      yield* storage.remove(key(sessionID)).pipe(Effect.ignore)
      yield* elog.info("goal cleared", { sessionID })
      yield* bus.publish(Event.Updated, { sessionID, goal: undefined })
    })

    const bumpReact = Effect.fn("SessionGoal.bumpReact")(function* (sessionID: SessionID) {
      const goal = yield* read(sessionID)
      if (!goal) return 0
      const next = { ...goal, react: goal.react + 1 }
      yield* write(sessionID, next satisfies Goal)
      return next.react
    })

    return Service.of({ set, get, clear, bumpReact })
  }),
)

/**
 * Cap on goal-driven main-loop re-entries per turn -- the safety valve against
 * a never-satisfiable condition burning tokens forever. Higher than spawned
 * supervisors' MAX_PRE_REACT (=3) because main-session goals are usually larger.
 * MAX_GOAL_REACT is a fixed constant; it is not read from hordecode.json.
 */
export const MAX_GOAL_REACT = 12

/** What the judge call gave back: a verdict, or why there is none. */
export type Judgement = { verdict: Verdict } | { failed: string }

/**
 * Goal stop-condition gate (main agent only). Before honoring a stop, an independent judge reads the transcript and
 * decides whether the active goal is satisfied. Not satisfied -> inject the judge's reason as a synthetic user turn and
 * signal the caller to keep working (return true). The caller supplies the judge call, so it takes the same model path as
 * the conversation (opencode session/goal-judge.ts); MiMo 0.1.12 session/goal.ts calls the model on a path of its own.
 *
 * Without a verdict the stop is allowed and the goal stays: a provider hiccup must neither trap the user nor drop what
 * they asked for. The next turn of the session is checked again.
 *
 * Returns true when goal is NOT satisfied and a re-entry synthetic user message was injected. Returns false when goal is
 * satisfied, impossible, unchecked, or no goal is active.
 */
export const runGate = Effect.fn("Goal.runGate")(function* <E, R>(input: {
  sessionID: SessionID
  lastUser: MessageV2.User
  judgedMessageID?: MessageID
  judge: (condition: string) => Effect.Effect<Judgement, E, R>
  agentID?: string
}) {
  if ((input.agentID ?? "main") !== "main") return false
  const goal = yield* Service
  const sessions = yield* Session.Service
  const bus = yield* Bus.Service
  const elog = EffectLogger.create({ service: "Goal.runGate" })
  const slog = elog.with({ sessionID: input.sessionID })

  const active = yield* goal.get(input.sessionID)
  if (!active) return false
  if (!input.lastUser.model) return false

  const judgedMessageID = input.judgedMessageID
  const judgement = yield* input.judge(active.condition).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed<Judgement>({ failed: String(Cause.squash(cause)).slice(0, 200) }),
    ),
  )

  // The check takes seconds, and the user may have cleared or replaced the goal meanwhile: this verdict is then about
  // a goal that no longer exists.
  const current = yield* goal.get(input.sessionID)
  if (!current || current.condition !== active.condition) {
    yield* slog.info("goal changed during the check; verdict dropped")
    return false
  }

  if ("failed" in judgement) {
    yield* slog.warn("goal check failed; stopping with the goal kept", { error: judgement.failed })
    yield* bus.publish(Event.Updated, {
      sessionID: input.sessionID,
      goal: { condition: active.condition },
      lastVerdict: {
        ok: false,
        reason: `The goal could not be checked: ${judgement.failed}. The goal is kept and is checked again after your next message.`,
        attempt: active.react,
        messageID: judgedMessageID,
        error: true,
      },
    })
    return false
  }
  const verdict = judgement.verdict

  if (verdict.ok || verdict.impossible) {
    yield* slog.info("goal satisfied; allowing stop", {
      sessionID: input.sessionID,
      impossible: verdict.impossible === true,
    })
    yield* bus.publish(Event.Updated, {
      sessionID: input.sessionID,
      goal: undefined,
      lastVerdict: {
        ...verdict,
        attempt: active.react,
        messageID: judgedMessageID,
      },
    })
    yield* goal.clear(input.sessionID)
    return false
  }

  const count = yield* goal.bumpReact(input.sessionID)
  if (count > MAX_GOAL_REACT) {
    yield* slog.warn("goal hit MAX_GOAL_REACT cap; allowing stop", {
      sessionID: input.sessionID,
      condition: active.condition,
      count,
    })
    yield* bus.publish(Event.Updated, {
      sessionID: input.sessionID,
      goal: undefined,
      lastVerdict: { ...verdict, attempt: count, messageID: judgedMessageID },
    })
    yield* goal.clear(input.sessionID)
    return false
  }

  yield* slog.info("goal not satisfied; re-entering", { sessionID: input.sessionID, attempt: count })
  yield* bus.publish(Event.Updated, {
    sessionID: input.sessionID,
    goal: { condition: active.condition },
    lastVerdict: { ...verdict, attempt: count, messageID: judgedMessageID },
  })
  const reentry = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID: input.sessionID,
    agentID: input.lastUser.agentID,
    agent: input.lastUser.agent,
    model: input.lastUser.model,
    tools: (input.lastUser as any).tools,
    format: input.lastUser.format,
    time: { created: Date.now() },
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: reentry.id,
    sessionID: input.sessionID,
    type: "text",
    synthetic: true,
    text: [
      "<system-reminder>",
      `Your goal is not yet satisfied: "${active.condition}".`,
      "A judge reviewed the transcript and reported what is still missing:",
      verdict.reason,
      "Keep working toward the goal. Do not stop until it is genuinely met or impossible.",
      "</system-reminder>",
    ].join("\n"),
  } satisfies MessageV2.TextPart)
  return true
})

export * as Goal from "./goal"
