// Hordecode: status text for a sidebar Loops row (next run, last result, retry or disabled state), local time.
// The fields come from the cron scheduler's task list (packages/cron/src/cron-task.ts plus nextRunAt).
export type CronSidebarItem = {
  id: string
  name?: string
  cron: string
  prompt: string
  kind?: string
  recurring?: boolean
  lastFiredAt?: number
  lastError?: string
  retryAt?: number
  failedAt?: number
  attempts?: number
  lastMissedAt?: number
  nextRunAt?: number
  intervalSeconds?: number
}

// Hordecode: a loop's cron field holds the UTC minute/hour of its next one-shot fire, which reads as a
// daily time; show the loop's interval instead. Cron jobs keep their expression.
export function cronLabel(item: CronSidebarItem) {
  if (item.kind !== "loop") return item.cron
  const s = item.intervalSeconds
  if (s === undefined) return "loop"
  if (s >= 120 && s % 60 === 0) return `loop every ${s / 60}m`
  return `loop every ${s}s`
}

function pad(n: number) {
  return String(n).padStart(2, "0")
}

// The one cron time format in the TUI (tool row, sidebar Loops, /loops): compact, local, fits the sidebar.
export function shortLocalTime(at: number, now = Date.now()) {
  const d = new Date(at)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === new Date(now).toDateString()) return hm
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}

export type CronStatus = { text: string; level: "muted" | "warning" | "error" }

export function cronStatus(item: CronSidebarItem, now = Date.now()): CronStatus {
  if (item.failedAt !== undefined)
    return { text: `disabled after ${item.attempts ?? "repeated"} failures`, level: "error" }
  if (item.retryAt !== undefined && item.retryAt > now)
    return { text: `failed, retry ${shortLocalTime(item.retryAt, now)}`, level: "warning" }
  const parts: string[] = []
  if (item.nextRunAt !== undefined) parts.push(`next ${shortLocalTime(item.nextRunAt, now)}`)
  // A recurring failure records lastMissedAt + lastError (scheduler settleFailure); a success clears lastError.
  if (item.lastError) {
    const at = item.lastMissedAt ?? item.lastFiredAt
    parts.push(at !== undefined ? `last failed ${shortLocalTime(at, now)}` : "last failed")
  } else if (item.lastFiredAt !== undefined) parts.push(`last ran ${shortLocalTime(item.lastFiredAt, now)}`)
  return { text: parts.join(", "), level: item.lastError ? "warning" : "muted" }
}
