// Hordecode: merge the roots window (server default limit 100) with a wider mixed window, keeping only
// children whose ancestors are all present, so subagent-heavy days never displace roots from the list.
export const CHILD_SESSION_WINDOW = 300

export function mergeSessionWindows<T extends { id: string; parentID?: string | null }>(
  roots: readonly T[],
  mixed: readonly T[],
): T[] {
  const byID = new Map<string, T>()
  for (const r of roots) byID.set(r.id, r)
  const children = new Map<string, T>()
  for (const x of mixed) {
    if (!x.parentID) continue
    children.set(x.id, x)
  }
  // Admit a child when its parent chain reaches a loaded root through loaded children (cycle-safe).
  const admitted = new Set<string>()
  const ok = (x: T, seen: Set<string>): boolean => {
    if (!x.parentID) return byID.has(x.id)
    if (admitted.has(x.id)) return true
    if (seen.has(x.id)) return false
    seen.add(x.id)
    const parent = byID.get(x.parentID) ?? children.get(x.parentID)
    if (!parent) return false
    const good = ok(parent, seen)
    if (good) admitted.add(x.id)
    return good
  }
  for (const c of children.values()) if (ok(c, new Set())) byID.set(c.id, c)
  return [...byID.values()]
}

// A list reload must not drop sessions the TUI has open (their messages are loaded: the current session, a child
// opened from the sidebar, a System session) or their parent chain: the sidebar Directory, the subagent footer
// and sibling cycling all read them from the store. Result is sorted by id, the store's binary-search order.
export function keepOpenSessions<T extends { id: string; parentID?: string | null }>(
  next: readonly T[],
  current: readonly T[],
  isOpen: (id: string) => boolean,
): T[] {
  const byID = new Map<string, T>()
  for (const x of next) byID.set(x.id, x)
  const old = new Map(current.map((x) => [x.id, x] as const))
  for (const x of current) {
    if (!isOpen(x.id)) continue
    let cursor: T | undefined = x
    for (let depth = 0; cursor && depth < 16 && !byID.has(cursor.id); depth++) {
      byID.set(cursor.id, cursor)
      cursor = cursor.parentID ? old.get(cursor.parentID) : undefined
    }
  }
  return [...byID.values()].toSorted((a, b) => a.id.localeCompare(b.id))
}
