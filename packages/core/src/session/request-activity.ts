const active = new Map<string, number>()
const lastEnd = new Map<string, number>()

export function beginMainRequest(sessionID: string): void {
  active.set(sessionID, (active.get(sessionID) ?? 0) + 1)
}

export function endMainRequest(sessionID: string): void {
  const count = active.get(sessionID) ?? 0
  if (count <= 1) active.delete(sessionID)
  else active.set(sessionID, count - 1)
  lastEnd.set(sessionID, Date.now())
}

export function isMainRequestActive(sessionID: string): boolean {
  return (active.get(sessionID) ?? 0) > 0
}

export function lastMainRequestEnd(sessionID: string): number | undefined {
  return lastEnd.get(sessionID)
}

export function resetMainRequestActivity(): void {
  active.clear()
  lastEnd.clear()
}
