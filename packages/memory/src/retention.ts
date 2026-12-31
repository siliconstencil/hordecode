export const PROGRESS_RETENTION_KEEP = 1
// Usage-aware retention: no surveyed
// memory system deletes by age or usage threshold and forgetting did not improve LongMemEval accuracy, so retention only
// collapses exact duplicates, and the copy kept is the most recalled one (then the newest), so recall history survives.

type Row = { id: number; path: string; body: string; last_indexed_at: number; hit_count?: number; last_hit_at?: number | null }

function normalize(body: string): string {
  return body.toLowerCase().replace(/\s+/g, " ").trim()
}

// Collapses repeated progress.md rows. Earlier versions grouped by the first four words, which merged distinct notes
// that only started alike ("Task 1 done ...") and dropped the older one even when it was the one being recalled.
// Rows now group only when the whole normalized body is the same.
export function selectRetentionVictims(rows: Row[]): number[] {
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    if (!r.path.includes("progress.md")) continue
    const key = normalize(r.body)
    const arr = groups.get(key) ?? []
    arr.push(r)
    groups.set(key, arr)
  }
  const victims: number[] = []
  for (const arr of groups.values()) {
    if (arr.length <= PROGRESS_RETENTION_KEEP) continue
    arr.sort((a, b) => (b.hit_count ?? 0) - (a.hit_count ?? 0) || b.last_indexed_at - a.last_indexed_at || b.id - a.id)
    for (let i = PROGRESS_RETENTION_KEEP; i < arr.length; i++) victims.push(arr[i]!.id)
  }
  return victims
}
