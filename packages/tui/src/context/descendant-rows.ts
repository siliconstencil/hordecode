// Hordecode: the rows of every descendant of a session, walked breadth first through a
// children lookup. The sidebar cost adds every descendant (core subagentSpend) and the server
// spend cap walks the whole tree (opencode budget.ts treeRows); loading only the visible direct
// children on reopen left the sidebar below the cap. `limit` bounds the walk for a
// very large tree; a cycle cannot loop because each id is visited once.
export const DESCENDANT_ROW_LIMIT = 500

export async function loadDescendantRows<T extends { id: string }>(
  rootID: string,
  childrenOf: (sessionID: string) => Promise<readonly T[]>,
  limit = DESCENDANT_ROW_LIMIT,
): Promise<T[]> {
  const out: T[] = []
  const seen = new Set([rootID])
  let frontier = [rootID]
  while (frontier.length > 0 && out.length < limit) {
    const next: string[] = []
    const lists = await Promise.all(frontier.map((id) => childrenOf(id).catch(() => [] as readonly T[])))
    for (const list of lists) {
      for (const row of list) {
        if (seen.has(row.id) || out.length >= limit) continue
        seen.add(row.id)
        out.push(row)
        next.push(row.id)
      }
    }
    frontier = next
  }
  return out
}
