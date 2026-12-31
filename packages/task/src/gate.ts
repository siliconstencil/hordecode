import { Cause, Effect } from "effect"
import { TaskRegistry } from "./registry"
import type { SessionID } from "@opencode-ai/core/session/schema"

/**
 * Cap on stop-gate ReAct re-entries when a subagent finishes with
 * non-terminal tasks on the board. Lower than the main-session cap because
 * subagents have shorter lifetimes; if 2 nudges don't close the work, the
 * supervisor returns "partial"/"blocked" and the main session picks it up.
 */
export const MAX_TASK_GATE_SUBAGENT_REACT = 2

/**
 * Cap on stop-gate ReAct re-entries on the main session loop. Higher than
 * the subagent cap because a main session is long-lived and the gate is the
 * last defense before stop. Lower than MAX_GOAL_REACT (12) because there is
 * no judge model -- only DB state -- so we can't disambiguate "model is still
 * working" from "model is stalling".
 */
// Hordecode-own (departs from MiMo 0.1.12 task/gate.ts, cap 3): one nudge per user turn. Field
// With the user saying "create them, do not do them" the cap of 3 gave three
// no-op turns. The caller also skips a board it already nudged over (TaskGateState.acknowledge).
export const MAX_TASK_GATE_MAIN_REACT = 1

/** Stable key of an unfinished board (id and status of each task), for TaskGateState.acknowledge. */
export const boardKey = (tasks: readonly { id: string; status: string }[]): string =>
  tasks
    .map((t) => `${t.id}:${t.status}`)
    .sort()
    .join(",")

export type GateMode = "subagent" | "main"

export type Decision =
  | { needReentry: false; capExceeded: false; incompleteTasks: [] }
  | { needReentry: true; reentryText: string; incompleteTasks: string[]; capExceeded: false; board: string }
  | { needReentry: false; capExceeded: true; incompleteTasks: string[]; board: string }
  | { needReentry: false; capExceeded: false; incompleteTasks: []; error: string }

export interface DecideInput {
  session_id: SessionID
  /**
   * Subagent path: supervisorID -- only that supervisor's tasks count.
   * Main path: undefined -- every non-terminal task in the session counts
   * (catches subagent-orphaned tasks; see spec "Owner semantics").
   */
  owner?: string
  reactCount: number
  maxReact: number
  mode: GateMode
}

const buildReentryText = (
  incomplete: { id: string; status: string; summary: string }[],
  mode: GateMode,
): string => {
  // Headline shifts with mode because owner semantics differ:
  //   subagent: owner=supervisorID -- every listed task IS owned by the recipient
  //     ("you own" is literally true).
  //   main:     owner=undefined -- list spans all session tasks, including
  //     subagent-orphaned ones the recipient never created. Saying "you own"
  //     would mislead main into preferring `task abandon` over completing
  //     orphan work, defeating the safety-net purpose.
  const headline =
    mode === "subagent"
      ? "You are about to finish, but these tasks you own are still unfinished:"
      : "You are about to finish, but these tasks in this session are still unfinished:"
  const closingLine =
    mode === "subagent"
      ? "Then re-emit your final message starting with the **Status**/**Summary** header."
      : "Then continue or respond."
  return [
    "<system-reminder>",
    headline,
    ...incomplete.map((t) => `- ${t.id} (${t.status}): ${t.summary}`),
    "For EACH: complete the work then `task done <id> <summary>`, or `task abandon <id> <reason>` if it is genuinely not needed.",
    ...(mode === "main"
      ? [
          "If the user asked to leave these tasks open, do not work on them: say they stay open and stop. This reminder is not repeated for the same tasks.",
        ]
      : []),
    closingLine,
    "</system-reminder>",
  ].join("\n")
}

/**
 * Pure decision: list non-terminal tasks for (session, owner), return
 * one of three branches (empty / nudge-text / cap-exceeded). Caller owns
 * synthetic-message injection and cap-state management.
 *
 * Registry failures fail closed: a DB error must never look like an empty
 * board and let the caller stop cleanly.
 */
export const decide = Effect.fn("TaskGate.decide")(function* (input: DecideInput) {
  const reg = yield* TaskRegistry.Service
  const listed = yield* reg
    .list({
      session_id: input.session_id,
      owner: input.owner,
      include_terminal: false,
    })
    .pipe(
      Effect.map((tasks) => ({ ok: true as const, tasks })),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
        const squashed = Cause.squash(cause)
        const reason = squashed instanceof Error ? squashed.message : String(squashed)
        return Effect.succeed({ ok: false as const, error: reason })
      }),
    )
  if (!listed.ok) {
    return {
      needReentry: false,
      capExceeded: false,
      incompleteTasks: [],
      error: listed.error,
    } satisfies Decision
  }
  const tasks = listed.tasks

  // include_terminal:false keeps `blocked` (it's non-terminal). Drop it here:
  // a blocked task is one the supervisor genuinely can't proceed on, so nudging
  // "complete or abandon" would loop unanswerable. Mirrors the original
  // supervisor/spawn.ts gate filter that this helper preserves.
  const actionable = tasks.filter((t) => t.status === "open" || t.status === "in_progress")

  if (actionable.length === 0) {
    return { needReentry: false, capExceeded: false, incompleteTasks: [] } satisfies Decision
  }

  if (input.reactCount >= input.maxReact) {
    return {
      needReentry: false,
      capExceeded: true,
      incompleteTasks: actionable.map((t) => t.id),
      board: boardKey(actionable),
    } satisfies Decision
  }

  return {
    needReentry: true,
    capExceeded: false,
    reentryText: buildReentryText(actionable, input.mode),
    incompleteTasks: actionable.map((t) => t.id),
    board: boardKey(actionable),
  } satisfies Decision
})

export * as TaskGate from "./gate"
