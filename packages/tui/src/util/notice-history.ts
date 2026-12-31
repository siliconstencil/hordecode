// Hordecode: bounded in-memory history of the toasts/notices this TUI process showed.
// Toasts last 5-8 s; a user who was away needs a place to read them later (palette "Notices").
// Nothing is persisted: the history lives as long as the process; the cap keeps memory flat.
export type NoticeLevel = "info" | "success" | "warning" | "error"

export type NoticeEntry = {
  at: number
  level: NoticeLevel
  title?: string
  message: string
}

export const NOTICE_HISTORY_LIMIT = 200

export function pushNotice(list: readonly NoticeEntry[], entry: NoticeEntry, limit = NOTICE_HISTORY_LIMIT) {
  const next = [...list, entry]
  return next.length > limit ? next.slice(next.length - limit) : next
}

// Warnings and errors newer than the last time the user opened the Notices dialog.
export function unseenAlerts(list: readonly NoticeEntry[], seenAt: number) {
  let n = 0
  for (const e of list) if (e.at > seenAt && (e.level === "warning" || e.level === "error")) n++
  return n
}

function pad(n: number) {
  return String(n).padStart(2, "0")
}

// Local time; the date is added only when the entry is not from today.
export function formatNoticeTime(at: number, now = Date.now()) {
  const d = new Date(at)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return time
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`
}
