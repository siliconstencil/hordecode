export type CronFields = {
  minute: number[]
  hour: number[]
  dom: number[]
  month: number[]
  dow: number[]
  // Vixie cron semantics: when both dom and dow are restricted (neither is `*`)
  // the predicate is OR -- fire on the day-of-month OR the day-of-week.
  // When one is `*` the predicate is AND (i.e. the restricted field alone
  // narrows fires). These flags record whether each field was originally `*`.
  domStar: boolean
  dowStar: boolean
}

const FIELD_RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
]

function expandField(token: string, [lo, hi]: [number, number]): number[] | null {
  const out = new Set<number>()
  for (const part of token.split(",")) {
    const [range, stepStr] = part.split("/")
    const step = stepStr ? parseInt(stepStr, 10) : 1
    if (!Number.isFinite(step) || step < 1) return null
    const [startStr, endStr] = range === "*" ? [String(lo), String(hi)] : range.split("-")
    const start = parseInt(startStr, 10)
    const end = endStr === undefined ? (stepStr ? hi : start) : parseInt(endStr, 10)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    if (start < lo || end > hi || start > end) return null
    for (let n = start; n <= end; n += step) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

const isStar = (token: string) => token === "*" || token === "*/1"

export function parseCronExpression(expr: string): CronFields | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const fields = parts.map((p, i) => expandField(p, FIELD_RANGES[i]))
  if (fields.some((f) => f === null)) return null
  return {
    minute: fields[0]!,
    hour: fields[1]!,
    dom: fields[2]!,
    month: fields[3]!,
    dow: fields[4]!,
    domStar: isStar(parts[2]!),
    dowStar: isStar(parts[4]!),
  }
}

export function computeNextCronRun(expr: string, from: Date, tz?: string): Date | null {
  const f = parseCronExpression(expr)
  if (!f) return null
  const limit = from.getTime() + 365 * 24 * 60 * 60 * 1000
  const zone = tz && tz !== "UTC" && tz !== "Etc/UTC" ? tz : undefined
  if (zone) return computeNextCronRunTz(f, from.getTime(), limit, zone)
  const d = new Date(from.getTime())
  d.setUTCSeconds(0, 0)
  d.setUTCMinutes(d.getUTCMinutes() + 1)
  while (d.getTime() <= limit) {
    const dayMatches =
      f.domStar || f.dowStar
        ? f.dom.includes(d.getUTCDate()) && f.dow.includes(d.getUTCDay())
        : f.dom.includes(d.getUTCDate()) || f.dow.includes(d.getUTCDay())
    if (
      f.month.includes(d.getUTCMonth() + 1) &&
      dayMatches &&
      f.hour.includes(d.getUTCHours()) &&
      f.minute.includes(d.getUTCMinutes())
    )
      return d
    d.setUTCMinutes(d.getUTCMinutes() + 1)
  }
  return null
}

type WallParts = { year: number; month: number; day: number; hour: number; minute: number }

const makeZonedFormatter = (tz: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })

const formatToWall = (fmt: Intl.DateTimeFormat, date: Date): WallParts => {
  const parts: Record<string, string> = {}
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value
  // hour12:false may still yield "24" for midnight in some engines.
  let hour = parseInt(parts.hour ?? "0", 10)
  if (hour === 24) hour = 0
  return {
    year: parseInt(parts.year ?? "0", 10),
    month: parseInt(parts.month ?? "0", 10),
    day: parseInt(parts.day ?? "0", 10),
    hour,
    minute: parseInt(parts.minute ?? "0", 10),
  }
}

// Wall-clock evaluation: walk UTC instants minute by minute, read the wall
// time in tz at each instant, and match the cron fields against wall parts.
// The returned Date is the UTC instant. DST caveat: a wall minute that does
// not exist (spring-forward gap) is skipped, and a repeated wall minute
// (fall-back) matches twice -- the same behavior as most cron daemons.
function computeNextCronRunTz(f: CronFields, fromMs: number, limitMs: number, tz: string): Date | null {
  const fmt = makeZonedFormatter(tz)
  const offsetAt = (ms: number) => {
    const w = formatToWall(fmt, new Date(ms))
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - ms
  }
  let utc = Math.floor(fromMs / 60_000) * 60_000 + 60_000
  let hourStart = -1
  let hourOffset = 0
  let perMinute = false
  while (utc <= limitMs) {
    const hour = Math.floor(utc / 3_600_000) * 3_600_000
    if (hour !== hourStart) {
      hourStart = hour
      const startOffset = offsetAt(hour)
      perMinute = startOffset !== offsetAt(hour + 3_600_000)
      hourOffset = startOffset
    }
    const d = perMinute ? new Date(utc + offsetAt(utc)) : new Date(utc + hourOffset)
    const day = d.getUTCDate()
    const weekday = d.getUTCDay()
    const dayMatches =
      f.domStar || f.dowStar
        ? f.dom.includes(day) && f.dow.includes(weekday)
        : f.dom.includes(day) || f.dow.includes(weekday)
    if (
      f.month.includes(d.getUTCMonth() + 1) &&
      dayMatches &&
      f.hour.includes(d.getUTCHours()) &&
      f.minute.includes(d.getUTCMinutes())
    )
      return new Date(utc)
    utc += 60_000
  }
  return null
}

export function findLatestCronRun(expr: string, from: Date, min: Date, tz?: string): Date | null {
  const f = parseCronExpression(expr)
  if (!f) return null
  const minMs = min.getTime()
  let utc = Math.floor(from.getTime() / 60_000) * 60_000
  const zone = tz && tz !== "UTC" && tz !== "Etc/UTC" ? tz : undefined
  if (zone) {
    const fmt = makeZonedFormatter(zone)
    const offsetAt = (ms: number) => {
      const w = formatToWall(fmt, new Date(ms))
      return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - ms
    }
    let hourStart = -1
    let hourOffset = 0
    let perMinute = false
    while (utc >= minMs) {
      const hour = Math.floor(utc / 3_600_000) * 3_600_000
      if (hour !== hourStart) {
        hourStart = hour
        const startOffset = offsetAt(hour)
        perMinute = startOffset !== offsetAt(hour + 3_600_000)
        hourOffset = startOffset
      }
      const d = perMinute ? new Date(utc + offsetAt(utc)) : new Date(utc + hourOffset)
      const month = d.getUTCMonth() + 1
      const day = d.getUTCDate()
      const weekday = d.getUTCDay()
      const dayMatches =
        f.domStar || f.dowStar
          ? f.dom.includes(day) && f.dow.includes(weekday)
          : f.dom.includes(day) || f.dow.includes(weekday)
      if (
        f.month.includes(month) &&
        dayMatches &&
        f.hour.includes(d.getUTCHours()) &&
        f.minute.includes(d.getUTCMinutes())
      )
        return new Date(utc)
      utc -= 60_000
    }
    return null
  }
  while (utc >= minMs) {
    const d = new Date(utc)
    const dayMatches =
      f.domStar || f.dowStar
        ? f.dom.includes(d.getUTCDate()) && f.dow.includes(d.getUTCDay())
        : f.dom.includes(d.getUTCDate()) || f.dow.includes(d.getUTCDay())
    if (
      f.month.includes(d.getUTCMonth() + 1) &&
      dayMatches &&
      f.hour.includes(d.getUTCHours()) &&
      f.minute.includes(d.getUTCMinutes())
    )
      return d
    utc -= 60_000
  }
  return null
}

export function cronToHuman(expr: string): string {
  const m = expr.match(/^\*\/(\d+) \* \* \* \*$/)
  if (m) return `every ${m[1]} minutes`
  if (expr === "0 * * * *") return "hourly"
  const dayMap: Record<string, string> = { "1-5": "weekdays", "0,6": "weekends" }
  const wd = expr.match(/^(\d+) (\d+) \* \* (.+)$/)
  if (wd && dayMap[wd[3]]) return `${dayMap[wd[3]]} at ${wd[2]}:${wd[1].padStart(2, "0")}`
  const pinned = expr.match(/^(\d+) (\d+) (\d+) (\d+) \*$/)
  if (pinned) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return `${months[+pinned[4] - 1]} ${pinned[3]} ${pinned[2]}:${pinned[1].padStart(2, "0")}`
  }
  return expr
}
