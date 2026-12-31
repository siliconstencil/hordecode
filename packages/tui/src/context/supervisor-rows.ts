type SupervisorRow = {
  session_id: string
  supervisor_id: string
  mode?: string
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

// One pass over the store, then a lookup per session. Asking the whole store again for every child session made each
// supervisor refresh cost rows x children (measured: 127 subagents kept the screen busy for seconds at a time).
export function supervisorRowsBySession<T extends SupervisorRow>(store: Record<string, readonly T[]>) {
  const bySession = new Map<string, T[]>()
  for (const row of dedupeSupervisors(Object.values(store).flat())) {
    const rows = bySession.get(row.session_id)
    if (rows) rows.push(row)
    else bySession.set(row.session_id, [row])
  }
  return (sessionID: string): readonly T[] => bySession.get(sessionID) ?? []
}

// The store lists a refresh has to write: the session's own list and the list of every child session it names. A list
// without a change is left out and an unchanged row keeps its object, so an idle poll wakes nothing on the screen.
export function refreshedSupervisorLists<T extends SupervisorRow & { time_created: number }>(
  store: Record<string, readonly T[]>,
  sessionID: string,
  rows: readonly T[],
): Map<string, T[]> {
  const lists = new Map<string, T[]>([[sessionID, [...rows]]])
  for (const row of rows) {
    if (!row.session_id || row.session_id === sessionID) continue
    lists.set(row.session_id, dedupeSupervisors([...(lists.get(row.session_id) ?? store[row.session_id] ?? []), row]))
  }
  const changed = new Map<string, T[]>()
  for (const [key, list] of lists) {
    const before = store[key]
    const known = new Map((before ?? []).map((row) => [JSON.stringify(row), row]))
    const next = list.toSorted((a, b) => a.time_created - b.time_created).map((row) => known.get(JSON.stringify(row)) ?? row)
    if (before && before.length === next.length && next.every((row, index) => row === before[index])) continue
    changed.set(key, next)
  }
  return changed
}
