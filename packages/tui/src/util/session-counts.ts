export type SessionCounts = {
  turns: number
  steps: number
  createdAt: number | null
}

// TS1: Hordecode-own counter; the server aggregate is the only source, so a
// malformed body must not overwrite a good cached value.
export function parseSessionCounts(value: unknown): SessionCounts | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const body = value as Record<string, unknown>
  if (typeof body.turns !== "number" || typeof body.steps !== "number") return undefined
  if (body.createdAt !== null && typeof body.createdAt !== "number") return undefined
  return { turns: body.turns, steps: body.steps, createdAt: body.createdAt }
}

// TS1b: a message event only needs a refresh when it is a new user message or
// the first completed assistant message. Updates to either do not change a
// count, and streaming assistant updates are skipped.
export function countsRefreshReason(
  input: { id: string; role: string; completed: boolean; existed: boolean },
  completedSeen: Set<string>,
): "user" | "assistant" | undefined {
  if (input.role === "user") return input.existed ? undefined : "user"
  if (input.role !== "assistant" || !input.completed) return undefined
  if (completedSeen.has(input.id)) return undefined
  completedSeen.add(input.id)
  return "assistant"
}

export function createCountsRefresher(input: {
  load: (sessionID: string) => Promise<SessionCounts>
  onValue: (sessionID: string, value: SessionCounts) => void
}) {
  const values = new Map<string, SessionCounts>()
  const inflight = new Map<string, Promise<void>>()
  const dirty = new Set<string>()

  // TS1b: a completion that lands during a load is not lost. Mark the session
  // dirty and run exactly one trailing load once the current one settles.
  const start = (sessionID: string): Promise<void> => {
    const task = input
      .load(sessionID)
      .then((value) => {
        values.set(sessionID, value)
        input.onValue(sessionID, value)
      })
      .catch((error: unknown) => {
        // TS1: never present windowed numbers as whole-session counts; the
        // caller shows "--" until a good value arrives, so the failure is
        // surfaced here rather than silently frozen.
        console.warn("session counts refresh failed", { sessionID, error })
      })
      .finally(() => {
        if (inflight.get(sessionID) === task) inflight.delete(sessionID)
        if (dirty.delete(sessionID)) start(sessionID)
      })
    inflight.set(sessionID, task)
    return task
  }

  return {
    get(sessionID: string) {
      return values.get(sessionID)
    },
    refresh(sessionID: string) {
      const existing = inflight.get(sessionID)
      if (existing) {
        dirty.add(sessionID)
        return existing
      }
      return start(sessionID)
    },
  }
}
