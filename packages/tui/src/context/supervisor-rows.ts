type SupervisorRow = {
  session_id: string
  supervisor_id: string
  time_updated?: number
  agent?: string
}

// A row inserted best-effort from an event before hydration carries agent
// "unknown" and a Date.now() timestamp, so it can look newer than the hydrated
// row. A child row can also be hydrated under both its parent session key and
// its own session key. Keep one row per (session, supervisor): the hydrated
// copy wins over a fallback regardless of time, otherwise the newest copy wins.
export function dedupeSupervisors<T extends SupervisorRow>(rows: readonly T[]): T[] {
  const byKey = new Map<string, T>()
  for (const row of rows) {
    const key = `${row.session_id}\0${row.supervisor_id}`
    const previous = byKey.get(key)
    if (!previous) {
      byKey.set(key, row)
      continue
    }
    const rowIsFallback = row.agent === "unknown"
    const previousIsFallback = previous.agent === "unknown"
    if (rowIsFallback !== previousIsFallback) {
      if (previousIsFallback) byKey.set(key, row)
      continue
    }
    if ((row.time_updated ?? 0) > (previous.time_updated ?? 0)) byKey.set(key, row)
  }
  return [...byKey.values()]
}
