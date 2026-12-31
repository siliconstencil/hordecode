import { interruptedMetadata } from "./interrupted-metadata"
import { Effect } from "effect"
import { AbortedError, SessionV1 } from "@opencode-ai/core/v1/session"
import type { SessionID } from "./schema"

// Rows younger than this are left alone unless the session is known idle.
export const ORPHAN_AGE_MS = 3_600_000

export interface OrphanSweepDeps {
  messages: (sessionID: SessionID) => Effect.Effect<SessionV1.WithParts[], unknown>
  isRunning: (agentID: string) => Effect.Effect<boolean>
  updateMessage: (msg: SessionV1.Info) => Effect.Effect<unknown>
}

// Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:2553-2614:
// settle assistant rows a crash or interrupt left without `time.completed`.
// Deviation from MiMo 0.1.12 prompt.ts:2553-2614: MiMo gates only on the
// session-wide idle flag, but session status is published by the main slice
// alone, so a live subagent slice can read idle. Skip any row whose own slice
// still has a live runner before applying the age/immediate gate.
export const sweepOrphanAssistants = Effect.fn("Session.sweepOrphanAssistants")(function* (
  deps: OrphanSweepDeps,
  sessionID: SessionID,
  immediate: boolean,
) {
  const now = Date.now()
  const msgs = yield* deps.messages(sessionID)
  for (const m of msgs) {
    if (m.info.role !== "assistant") continue
    if (m.info.time?.completed) continue
    if (yield* deps.isRunning(m.info.agentID ?? "main")) continue
    const created = m.info.time?.created ?? 0
    if (!immediate && now - created < ORPHAN_AGE_MS) continue
    m.info.time = { ...m.info.time, completed: now }
    m.info.error =
      m.info.error ??
      new AbortedError({ message: "Abandoned: previous request interrupted before completion" }).toObject()
    yield* deps.updateMessage(m.info)
  }
})

export interface OrphanToolSweepDeps {
  messages: (sessionID: SessionID) => Effect.Effect<SessionV1.WithParts[], unknown>
  isRunning: (agentID: string) => Effect.Effect<boolean>
  updatePart: <T extends SessionV1.Part>(part: T) => Effect.Effect<T, unknown>
}

const abortedToolState = (state: SessionV1.ToolState, end: number): SessionV1.ToolState => ({
  status: "error",
  input: state.input,
  error: "Tool execution aborted",
  metadata: interruptedMetadata("metadata" in state ? state.metadata : undefined, "Tool execution aborted"),
  time: { start: "time" in state ? state.time.start : end, end },
})

// Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:2621-2649:
// repair tool parts a killed process left `running`/`pending`. Main slice only:
// session status is published by the main slice alone, so a subagent can still
// execute while the session reads idle. Skip the sweep entirely when the main
// runner is live, mirroring the idle precondition in MiMo 0.1.12 prompt.ts:2621.
export const sweepOrphanToolParts = Effect.fn("Session.sweepOrphanToolParts")(function* (
  deps: OrphanToolSweepDeps,
  sessionID: SessionID,
  idle: boolean,
) {
  if (!idle) return
  if (yield* deps.isRunning("main")) return
  const end = Date.now()
  const msgs = yield* deps.messages(sessionID)
  for (const m of msgs) {
    if (m.info.role !== "assistant") continue
    for (const part of m.parts) {
      if (part.type !== "tool") continue
      if (part.state.status !== "running" && part.state.status !== "pending") continue
      yield* deps
        .updatePart({ ...part, state: abortedToolState(part.state, end) })
        .pipe(Effect.catchCause(() => Effect.logWarning("failed to settle orphan tool part")))
    }
  }
})
