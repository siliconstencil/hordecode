// formatReset is from opencode 2.2.5 packages/tui/src/util/usage-limits.ts (unchanged); the rest
// is new, because upstream's TUI shows only Console budgets and no Go meters.
import type { UsageLimitsGo, UsageLimitsMeter } from "@opencode-ai/sdk/v2"

export type GoLevel = "ok" | "warning" | "danger"

/** Go refuses requests once a window is used up, so a refused window is danger whatever its percent says. */
export function goLevel(meter: UsageLimitsMeter): GoLevel {
  if (meter.limited || meter.percent >= 90) return "danger"
  if (meter.percent >= 70) return "warning"
  return "ok"
}

/** The three windows in the order Go lists them; `rolling` is the 5 hour window. */
export function goRows(go: UsageLimitsGo) {
  return [
    { key: "rolling", label: "5 hour", ...go.rolling },
    { key: "weekly", label: "Weekly", ...go.weekly },
    { key: "monthly", label: "Monthly", ...go.monthly },
  ]
}

/** One compact prompt-footer label when a Go window refuses requests. */
export function goLimitLabel(providerID: string | undefined, go: UsageLimitsGo | undefined): string | undefined {
  if (providerID !== "opencode-go" || !go) return
  return goRows(go).some((row) => row.limited) ? "Go limit reached" : undefined
}

/** A bar of `width` cells for a 0..100 percent. */
export function goBar(percent: number, width = 10) {
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width)
  return "■".repeat(filled) + "□".repeat(width - filled)
}

/** When limits reset: the day, with the time unless it is midnight here, or just the time when that is today. */
export function formatReset(at: number) {
  const date = new Date(at)
  // ICU puts a narrow no-break space before AM/PM, which terminals may draw at the wrong width.
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/ /g, " ")
  if (date.toDateString() === new Date().toDateString()) return `${time} today`
  const day = date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
  return date.getHours() === 0 && date.getMinutes() === 0 ? day : `${day}, ${time}`
}

/** How long ago the shown meters were fetched. */
export function formatUsageAge(at: number, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return "just now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`
  return `${Math.floor(hours / 24)}d ago`
}
