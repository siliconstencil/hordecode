import { Effect } from "effect"
import { sql } from "drizzle-orm"
import type { Database } from "@opencode-ai/core/database/database"
import { treeSpend, type Spend, type SpendSession } from "@opencode-ai/core/session/spend"
import type { Session } from "./session"
import type { SessionID } from "./schema"

export type TreeBudget = {
  rootID: SessionID
  spend: Spend
}

function rowsOf(session: Session.Info): SpendSession {
  return {
    id: session.id,
    parentID: session.parentID,
    agent: session.agent,
    cost: session.cost,
    tokens: session.tokens,
  }
}

// Every session row in the tree rooted at `rootID`, loaded once so the pure
// tree-spend helper makes the same sum the TUI shows.
export function treeRows(sessions: Session.Interface, rootID: SessionID): Effect.Effect<SpendSession[]> {
  return Effect.gen(function* () {
    const rows: SpendSession[] = []
    const seen = new Set<string>()
    const walk = (id: SessionID): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (seen.has(id)) return
        seen.add(id)
        const info = yield* sessions.get(id).pipe(Effect.orElseSucceed(() => undefined))
        if (info) rows.push(rowsOf(info))
        const children = yield* sessions.children(id).pipe(Effect.orElseSucceed(() => []))
        yield* Effect.forEach(children, (child) => walk(child.id), { discard: true })
      })
    yield* walk(rootID)
    return rows
  })
}

export function treeBudget(sessions: Session.Interface, sessionID: SessionID): Effect.Effect<TreeBudget> {
  return Effect.gen(function* () {
    const rootID = yield* rootOf(sessions, sessionID)
    const rows = yield* treeRows(sessions, rootID)
    return { rootID, spend: treeSpend(rootID, rows) }
  })
}

// One supervisor's own spend (its session + descendants), the same scope as
// the completion notification (supervisor spawn.ts spawnNotificationContent), so status,
// wait and the notification report one number for the same child.
export function subtreeSpend(sessions: Session.Interface, sessionID: SessionID): Effect.Effect<Spend> {
  return Effect.gen(function* () {
    const rows = yield* treeRows(sessions, sessionID)
    return treeSpend(sessionID, rows)
  })
}

export function rootOf(sessions: Session.Interface, sessionID: SessionID): Effect.Effect<SessionID> {
  return Effect.gen(function* () {
    const seen = new Set<string>()
    let current = sessionID
    while (!seen.has(current)) {
      seen.add(current)
      const info = yield* sessions.get(current).pipe(Effect.orElseSucceed(() => undefined))
      if (!info?.parentID) return current
      current = info.parentID
    }
    return current
  })
}

// One reminder per crossing: the key carries the root and the cap, so raising the
// cap lets the next threshold produce a fresh reminder.
const reminded = new Set<string>()

// A limit raised from the interactive prompt lives for this process only; the
// configured cap is the starting point for every tree.
const raised = new Map<string, number>()

export function effectiveLimit(rootID: string, configured: number): number {
  return raised.get(rootID) ?? configured
}

export function raiseLimit(rootID: string, configured: number, by: number): number {
  const next = effectiveLimit(rootID, configured) + by
  raised.set(rootID, next)
  return next
}

// Limits are compared in integer micro-dollars so a value that is exactly at the
// threshold cannot miss on binary floating point (1.5 * 0.8 is 1.2000000000000002).
export function atLeast(cost: number, limit: number): boolean {
  return Math.round(cost * 1_000_000) >= Math.round(limit * 1_000_000)
}

export function claimReminder(rootID: string, limit: number): boolean {
  const key = `${rootID}:${limit}`
  if (reminded.has(key)) return false
  reminded.add(key)
  return true
}

// Hordecode: a daily cap counts every session in this installation's
// database, not one tree. The rows are the assistant message costs contract
// usage already reads, so the two caps share one source of truth.
export function dailyCost(db: Database.Interface["db"], since: number) {
  return db
    .all<{ cost: number }>(
      sql`SELECT coalesce(sum(json_extract(data, '$.cost')), 0) AS cost
          FROM message
          WHERE json_extract(data, '$.role') = 'assistant'
            AND time_created >= ${since}`,
    )
    .pipe(
      Effect.map((rows) => Number(rows[0]?.cost ?? 0)),
      // A failed budget query must not silently lift the cap: die instead of
      // continuing the turn with an unknown day total.
      Effect.orDie,
    )
}

// Hordecode: the local calendar day of the server process, as epoch
// milliseconds so the SQL comparison needs no timezone conversion.
export function localDayStart(now: number): number {
  return new Date(now).setHours(0, 0, 0, 0)
}

// Hordecode: when a tree cap and a daily cap are both configured the
// call must honor both; the cap closest to its limit is the one that stops or
// raises first.
export type SpendCap = {
  kind: "tree" | "daily"
  key: string
  limit: number
  cost: number
}

export function stricterCap(caps: ReadonlyArray<SpendCap>): SpendCap | undefined {
  return caps.reduce<SpendCap | undefined>((best, cap) => {
    if (!best) return cap
    return cap.cost / cap.limit > best.cost / best.limit ? cap : best
  }, undefined)
}

// Hordecode: a limit under one cent printed with toFixed(2) read as "$0.00".
// Two decimals stay for whole-cent limits; finer limits keep up to
// four decimals, trailing zeros dropped.
export function formatLimit(limit: number): string {
  const cents = limit.toFixed(2)
  if (Math.abs(Number(cents) - limit) < 1e-9) return cents
  return String(Number(limit.toFixed(4)))
}

export function softReminderText(spend: Spend, limit: number): string {
  return `Spend: this session tree has used $${spend.cost.toFixed(4)} of its $${formatLimit(limit)} limit.`
}

export function budgetStopText(spend: Spend, limit: number): string {
  return `Budget exhausted: this session tree has used $${spend.cost.toFixed(4)} of its $${formatLimit(limit)} limit.`
}

// Hordecode: daily-cap text names the installation and the day, so the
// model and the user do not mistake it for the tree cap.
export function dailyReminderText(cost: number, limit: number): string {
  return `Spend: this installation has used $${cost.toFixed(4)} of its $${formatLimit(limit)} daily limit today.`
}

export function dailyStopText(cost: number, limit: number): string {
  return `Budget exhausted: this installation has used $${cost.toFixed(4)} of its $${formatLimit(limit)} daily limit.`
}

// Hordecode: one budget notice per exhaustion. The persisted
// history is the record, so a reopen does not repeat the notice either: when an
// earlier assistant message already carries the stop text of this cap at this
// limit, a later over-cap turn ends without a second error line. A raised limit
// changes the text, so the next exhaustion gets its own notice.
export function alreadyStopped(
  messages: ReadonlyArray<{ info: { id: string; role: string; error?: unknown; time?: { created?: number } } }>,
  currentID: string,
  kind: SpendCap["kind"],
  limit: number,
  // The daily cap resets each local day: only stops from `since` on count.
  since?: number,
): boolean {
  const marker =
    kind === "daily"
      ? `of its $${formatLimit(limit)} daily limit.`
      : `of its $${formatLimit(limit)} limit.`
  const scope = kind === "daily" ? "Budget exhausted: this installation" : "Budget exhausted: this session tree"
  return messages.some((message) => {
    if (message.info.id === currentID || message.info.role !== "assistant") return false
    if (since !== undefined && (message.info.time?.created ?? 0) < since) return false
    const error = message.info.error as { data?: { message?: unknown } } | undefined
    const text = error?.data?.message
    return typeof text === "string" && text.startsWith(scope) && text.endsWith(marker)
  })
}

// Hordecode-own: the spend question. Stop comes first so the preselected answer, and
// any Enter that lands on the question by accident, makes no further model call; raising the
// limit takes an explicit move to the second option.
export function spendQuestion(kind: SpendCap["kind"], cost: number, limit: number) {
  return {
    question:
      kind === "daily"
        ? `This installation has used $${cost.toFixed(4)} of its $${formatLimit(limit)} daily spend limit. Raise the limit or stop?`
        : `This session tree has used $${cost.toFixed(4)} of its $${formatLimit(limit)} spend limit. Raise the limit or stop?`,
    header: "Spend limit reached",
    options: [
      { label: "Stop", description: "End the turn now; no further model calls are made." },
      {
        label: "Raise limit by $5",
        description:
          kind === "daily"
            ? "Continue the installation with $5 more daily budget."
            : "Continue this session tree with $5 more budget.",
      },
    ],
  }
}
