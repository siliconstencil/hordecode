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

export function createCountsRefresher(input: {
  load: (sessionID: string) => Promise<SessionCounts>
  onValue: (sessionID: string, value: SessionCounts) => void
}) {
  const values = new Map<string, SessionCounts>()
  const inflight = new Map<string, Promise<void>>()

  return {
    get(sessionID: string) {
      return values.get(sessionID)
    },
    refresh(sessionID: string) {
      const existing = inflight.get(sessionID)
      if (existing) return existing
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
          inflight.delete(sessionID)
        })
      inflight.set(sessionID, task)
      return task
    },
  }
}
