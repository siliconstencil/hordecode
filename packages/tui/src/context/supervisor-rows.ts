type SupervisorRow = {
  session_id: string
  supervisor_id: string
  time_updated?: number
}

// A child supervisor row can be hydrated under both its parent session key and
// its own session key. Keep one row per (session, supervisor), preferring the
// newest copy so a live update in either bucket wins.
export function dedupeSupervisors<T extends SupervisorRow>(rows: readonly T[]): T[] {
  const byKey = new Map<string, T>()
  for (const row of rows) {
    const key = `${row.session_id}\0${row.supervisor_id}`
    const previous = byKey.get(key)
    if (!previous || (row.time_updated ?? 0) > (previous.time_updated ?? 0)) byKey.set(key, row)
  }
  return [...byKey.values()]
}
