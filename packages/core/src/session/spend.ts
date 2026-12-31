// Hordecode: a conversation's subagents run in child sessions (session.parentID),
// so their spend is not part of the root session's cost row. The root
// conversation surfaces show the tree total: own row plus every descendant.
// `horde stats` keeps counting each session row once.
export type SpendSession = {
  id?: string
  parentID?: string
  agent?: string
  cost?: number
  tokens?: {
    input: number
    output: number
    reasoning: number
    cache: {
      read: number
      write: number
    }
  }
}

export type Spend = {
  cost: number
  tokens: number
}

export function memoryWriterCost(sessions: ReadonlyArray<SpendSession>): number {
  return sessions
    .filter((session) => session.agent === "checkpoint-writer")
    .reduce((total, session) => total + (session.cost ?? 0), 0)
}

export function tokenTotal(tokens: SpendSession["tokens"]): number {
  if (!tokens) return 0
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
}

// Sums the cost and tokens of every descendant of `sessionID`. `childrenOf` may
// return only direct children; the walk recurses and a `seen` set stops cycles.
export function subagentSpend(
  sessionID: string,
  childrenOf: (sessionID: string) => ReadonlyArray<SpendSession>,
  seen: ReadonlySet<string> = new Set([sessionID]),
): Spend {
  return childrenOf(sessionID).reduce<Spend>(
    (total, child) => {
      if (!child.id || seen.has(child.id)) return total
      const nested = subagentSpend(child.id, childrenOf, new Set(seen).add(child.id))
      return {
        cost: total.cost + (child.cost ?? 0) + nested.cost,
        tokens: total.tokens + tokenTotal(child.tokens) + nested.tokens,
      }
    },
    { cost: 0, tokens: 0 },
  )
}

// A session tree's own row plus every descendant. `sessions` is the flat list of
// rows the caller already holds; the parent map is built once here.
export function treeSpend(rootID: string, sessions: ReadonlyArray<SpendSession>): Spend {
  const byParent = new Map<string, SpendSession[]>()
  for (const session of sessions) {
    if (!session.parentID) continue
    const siblings = byParent.get(session.parentID) ?? []
    siblings.push(session)
    byParent.set(session.parentID, siblings)
  }
  const own = sessions.find((session) => session.id === rootID)
  const descendants = subagentSpend(rootID, (id) => byParent.get(id) ?? [])
  return {
    cost: (own?.cost ?? 0) + descendants.cost,
    tokens: tokenTotal(own?.tokens) + descendants.tokens,
  }
}
