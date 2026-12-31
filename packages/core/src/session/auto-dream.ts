import { Effect } from "effect"
import { Database, and, eq, desc, asc, isNull, count, gt, not, inArray } from "@opencode-ai/core/storage"
import { SessionTable } from "./sql"
import { Log } from "@opencode-ai/core/util"
import { isMemoryWriteEnabled } from "@opencode-ai/memory/write-gate"

const log = Log.create({ service: "auto-dream" })

const DAY_MS = 24 * 60 * 60 * 1000
// A failed or crashed run does not consume the interval, but the next attempt
// waits this long so a run that keeps failing cannot repeat on every turn.
export const FAILED_RETRY_COOLDOWN_MS = DAY_MS
const DEFAULT_DREAM_INTERVAL_DAYS = 7
const DEFAULT_DISTILL_INTERVAL_DAYS = 30
const DEFAULT_DREAM_SESSION_INTERVAL = 5
const DEFAULT_DISTILL_SESSION_INTERVAL = 10
const MIN_SPAWN_GAP_MS = 10_000

export const AUTO_DREAM_TITLE = "Auto Dream"
export const AUTO_DISTILL_TITLE = "Auto Distill"
// A run starts under the running title and is promoted to the success title
// only after the prompt succeeds, so a failed or crashed run never consumes
// the 7-day / 30-day interval.
export const AUTO_DREAM_RUNNING_TITLE = "Auto Dream (running)"
export const AUTO_DISTILL_RUNNING_TITLE = "Auto Distill (running)"
export const AUTO_DREAM_FAILED_TITLE = "Auto Dream (failed)"
export const AUTO_DISTILL_FAILED_TITLE = "Auto Distill (failed)"

const SYSTEM_SESSION_TITLES: ReadonlySet<string> = new Set([
  AUTO_DREAM_TITLE,
  AUTO_DISTILL_TITLE,
  AUTO_DREAM_RUNNING_TITLE,
  AUTO_DISTILL_RUNNING_TITLE,
  AUTO_DREAM_FAILED_TITLE,
  AUTO_DISTILL_FAILED_TITLE,
])

export function isSystemSession(session: { title: string }): boolean {
  return SYSTEM_SESSION_TITLES.has(session.title)
}

let lastDreamSpawnTime = 0
let lastDistillSpawnTime = 0

// Test-only: reset the debounce timestamps. Production code never calls this;
// tests need it because shouldAutoDream/shouldAutoDistill mutate module-level
// state and there's no other way to make sequential tests independent without
// adding real wall-clock sleeps (which would add 10s of test time per call).
// Exported with a __ prefix so the lint surface flags any non-test caller.
export function __resetDebounceForTest() {
  lastDreamSpawnTime = 0
  lastDistillSpawnTime = 0
}

// The caller must prepend the code-generated dream scope block (exact
// directory, session ids, checkpoint paths, memory allowlist). The prompt
// files treat that block as binding.
export const DREAM_TASK = [
  "Run one automatic dream memory consolidation pass for the current project.",
  "",
  "Use the memory files as the working index and the raw hordecode trajectory database as the source of truth.",
  "Use bash for read-only SQLite and filesystem inspection. Do not modify the database.",
  "Consolidate only durable, verified information into project memory.",
].join("\n")

export const DISTILL_TASK = [
  "Run one automatic distill pass for the current project.",
  "",
  "Review the past month of sessions and identify repeated manual workflows worth packaging.",
  "Use the raw hordecode trajectory database as the source of truth and memory files to spot cross-session patterns.",
  "Inventory existing skills, agents, and commands first so you reuse or extend instead of duplicating.",
  "Use bash for read-only SQLite and filesystem inspection. Do not modify the database.",
  "Produce a compact shortlist, then create only the high-confidence missing assets.",
].join("\n")

function shouldAutoRun(input: {
  enabled: boolean
  intervalDays: number
  sessionInterval: number
  title: string
  attemptTitles: readonly string[]
  label: string
  directory?: string
}) {
  return Effect.gen(function* () {
    if (!input.enabled) return false

    const intervalMs = input.intervalDays * DAY_MS
    const lastRunWhere = [eq(SessionTable.title, input.title)]
    if (input.directory) lastRunWhere.push(eq(SessionTable.directory, input.directory))

    const lastRun = yield* Effect.sync(() =>
      Database.use((db) =>
        db
          .select({ time_created: SessionTable.time_created })
          .from(SessionTable)
          .where(and(...lastRunWhere))
          .orderBy(desc(SessionTable.time_created))
          .limit(1)
          .get(),
      ),
    )

    const now = Date.now()
    const elapsed = lastRun ? now - lastRun.time_created : Infinity

    const attemptWhere = [inArray(SessionTable.title, [...input.attemptTitles])]
    if (input.directory) attemptWhere.push(eq(SessionTable.directory, input.directory))
    const lastAttempt = yield* Effect.sync(() =>
      Database.use((db) =>
        db
          .select({ time_created: SessionTable.time_created })
          .from(SessionTable)
          .where(and(...attemptWhere))
          .orderBy(desc(SessionTable.time_created))
          .limit(1)
          .get(),
      ),
    )
    if (lastAttempt && now - lastAttempt.time_created < FAILED_RETRY_COOLDOWN_MS) {
      log.info(`auto-${input.label} skipped — last failed attempt too recent`, {
        lastAttemptAgoMin: Math.round((now - lastAttempt.time_created) / 60_000),
        cooldownHours: FAILED_RETRY_COOLDOWN_MS / 3_600_000,
      })
      return false
    }

    if (!lastRun) {
      const earliestWhere = [isNull(SessionTable.parent_id)]
      if (input.directory) earliestWhere.push(eq(SessionTable.directory, input.directory))
      const earliest = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ time_created: SessionTable.time_created })
            .from(SessionTable)
            .where(and(...earliestWhere))
            .orderBy(asc(SessionTable.time_created))
            .limit(1)
            .get(),
        ),
      )
      if (!earliest || now - earliest.time_created < intervalMs) {
        log.info(`auto-${input.label} skipped — project too young`, {
          projectAge: earliest ? Math.round((now - earliest.time_created) / DAY_MS) + "d" : "empty",
          interval: input.intervalDays + "d",
        })
        return false
      }
    }

    if (elapsed < intervalMs) {
      log.info(`auto-${input.label} skipped — last run too recent`, {
        lastRunAgo: Math.round(elapsed / DAY_MS) + "d",
        interval: input.intervalDays + "d",
      })
      return false
    }

    if (input.sessionInterval > 0 && input.directory) {
      const since = lastRun?.time_created ?? 0
      const completed = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ n: count() })
            .from(SessionTable)
            .where(
              and(
                eq(SessionTable.directory, input.directory!),
                isNull(SessionTable.parent_id),
                gt(SessionTable.time_created, since),
                not(inArray(SessionTable.title, Array.from(SYSTEM_SESSION_TITLES))),
              ),
            )
            .get(),
        ),
      )
      if ((completed?.n ?? 0) < input.sessionInterval) {
        log.info(`auto-${input.label} skipped — not enough sessions`, {
          completed: completed?.n ?? 0,
          required: input.sessionInterval,
        })
        return false
      }
    }

    log.info(`auto-${input.label} triggering`, {
      lastRun: lastRun ? new Date(lastRun.time_created).toISOString() : "never",
      interval: input.intervalDays + "d",
    })
    return true
  })
}

export type AutoDreamConfig = {
  dream?: { auto?: boolean; interval_days?: number; session_interval?: number }
  distill?: { auto?: boolean; interval_days?: number; session_interval?: number }
  memory?: { disable_write?: boolean }
}

export function shouldAutoDream(cfg: AutoDreamConfig, opts?: { directory?: string }) {
  // Memory writing off -> the consolidation pass that rewrites project memory
  // must not run either. Ported from v0.1.11 auto-dream.ts:113.
  if (!isMemoryWriteEnabled(cfg)) return Effect.succeed(false)
  const enabled = cfg.dream?.auto === true
  if (!enabled) return Effect.succeed(false)
  const now = Date.now()
  if (now - lastDreamSpawnTime < MIN_SPAWN_GAP_MS) return Effect.succeed(false)
  lastDreamSpawnTime = now
  const intervalDays = cfg.dream?.interval_days ?? DEFAULT_DREAM_INTERVAL_DAYS
  const sessionInterval = opts?.directory ? (cfg.dream?.session_interval ?? DEFAULT_DREAM_SESSION_INTERVAL) : 0
  return shouldAutoRun({
    enabled,
    intervalDays,
    sessionInterval,
    title: AUTO_DREAM_TITLE,
    attemptTitles: [AUTO_DREAM_RUNNING_TITLE, AUTO_DREAM_FAILED_TITLE],
    label: "dream",
    directory: opts?.directory,
  })
}

export function shouldAutoDistill(cfg: AutoDreamConfig, opts?: { directory?: string }) {
  // Distill reads memory to mine patterns and then auto-produces artifacts in the
  // background. With writing off, nothing should be produced automatically.
  // Ported from v0.1.11 auto-dream.ts:126.
  if (!isMemoryWriteEnabled(cfg)) return Effect.succeed(false)
  const enabled = cfg.distill?.auto === true
  if (!enabled) return Effect.succeed(false)
  const now = Date.now()
  if (now - lastDistillSpawnTime < MIN_SPAWN_GAP_MS) return Effect.succeed(false)
  lastDistillSpawnTime = now
  const intervalDays = cfg.distill?.interval_days ?? DEFAULT_DISTILL_INTERVAL_DAYS
  const sessionInterval = opts?.directory ? (cfg.distill?.session_interval ?? DEFAULT_DISTILL_SESSION_INTERVAL) : 0
  return shouldAutoRun({
    enabled,
    intervalDays,
    sessionInterval,
    title: AUTO_DISTILL_TITLE,
    attemptTitles: [AUTO_DISTILL_RUNNING_TITLE, AUTO_DISTILL_FAILED_TITLE],
    label: "distill",
    directory: opts?.directory,
  })
}

export * as AutoDream from "./auto-dream"
