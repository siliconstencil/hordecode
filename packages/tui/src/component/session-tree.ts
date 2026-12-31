// Hordecode: session list tree. Children render directly under their parent (newest first),
// nested children under theirs, and beyond `limit` children per parent an "N more" row expands
// the rest, so a long session with many subagents stays ordered and bounded. Departs from opencode-1.19.6 packages/tui/src/component/dialog-session-list.tsx,
// which lists roots only; MiMo 0.1.11 dialog-session-list.tsx:130-150 interleaves the current
// session's children with roots by recency.

export const CHILD_ROW_LIMIT = 3

export type TreeSession = {
  id: string
  parentID?: string | null
  time: { updated: number }
}

export type TreeRow =
  | { kind: "session"; id: string; depth: number; rootID: string }
  | { kind: "more"; parentID: string; hidden: number; depth: number; rootID: string }
  | { kind: "less"; parentID: string; depth: number; rootID: string }

export const MORE_PREFIX = "more:"

export function treeRowValue(row: TreeRow) {
  return row.kind === "session" ? row.id : `${MORE_PREFIX}${row.parentID}`
}

export function isToggleValue(value: string) {
  return value.startsWith(MORE_PREFIX)
}

export function toggleParentID(value: string) {
  return value.slice(MORE_PREFIX.length)
}

export function buildSessionTree<T extends TreeSession>(input: {
  sessions: readonly T[]
  // Top-level rows, in display order. A listed child id here is shown under its parent instead.
  rootOrder: readonly string[]
  // Children (any depth) allowed in the list; roots are always shown.
  listableChild: (session: T) => boolean
  expanded: ReadonlySet<string>
  // Ids whose ancestors are opened so the row is never hidden behind "N more".
  reveal?: readonly (string | undefined)[]
  // Ids rendered elsewhere (pinned); skipped where they would appear as children.
  skip?: ReadonlySet<string>
  // When true, a child whose parent is not shown becomes a top-level row (search results).
  orphansAsRoots?: boolean
  limit?: number
}): TreeRow[] {
  const limit = input.limit ?? CHILD_ROW_LIMIT
  const byID = new Map(input.sessions.map((s) => [s.id, s]))
  const children = new Map<string, T[]>()
  for (const s of input.sessions) {
    if (!s.parentID) continue
    if (!input.listableChild(s)) continue
    const list = children.get(s.parentID) ?? []
    list.push(s)
    children.set(s.parentID, list)
  }
  for (const list of children.values()) list.sort((a, b) => b.time.updated - a.time.updated)

  const open = new Set(input.expanded)
  for (const id of input.reveal ?? []) {
    let cursor = id ? byID.get(id) : undefined
    const seen = new Set<string>()
    while (cursor?.parentID && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      const siblings = children.get(cursor.parentID) ?? []
      const at = siblings.findIndex((s) => s.id === cursor!.id)
      if (at >= limit) open.add(cursor.parentID)
      cursor = byID.get(cursor.parentID)
    }
  }

  const rows: TreeRow[] = []
  const emitted = new Set<string>()
  const walk = (id: string, depth: number, rootID: string) => {
    if (emitted.has(id)) return
    emitted.add(id)
    rows.push({ kind: "session", id, depth, rootID })
    const list = (children.get(id) ?? []).filter((c) => !input.skip?.has(c.id) && !emitted.has(c.id))
    const isOpen = open.has(id)
    const shown = isOpen ? list : list.slice(0, limit)
    for (const child of shown) walk(child.id, depth + 1, rootID)
    if (list.length > limit) {
      rows.push(
        isOpen
          ? { kind: "less", parentID: id, depth: depth + 1, rootID }
          : { kind: "more", parentID: id, hidden: list.length - shown.length, depth: depth + 1, rootID },
      )
    }
  }

  const shownParent = (s: T) => {
    // A child is placed under its parent when the parent is reachable from a top-level row.
    let cursor: T | undefined = s
    const seen = new Set<string>()
    while (cursor?.parentID && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      if (!input.listableChild(cursor)) return false
      const parent = byID.get(cursor.parentID)
      if (!parent) return false
      if (topSet.has(parent.id)) return true
      cursor = parent
    }
    return false
  }
  const topSet = new Set(input.rootOrder.filter((id) => !byID.get(id)?.parentID))
  for (const id of input.rootOrder) {
    const s = byID.get(id)
    if (!s) continue
    if (s.parentID) {
      if (!input.listableChild(s)) continue
      if (shownParent(s)) continue
      if (!input.orphansAsRoots) continue
    }
    walk(id, 0, id)
  }
  return rows
}
