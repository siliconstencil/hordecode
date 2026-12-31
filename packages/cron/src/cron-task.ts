import { Effect, Schema, Semaphore } from "effect"
import { createHash, randomUUID } from "crypto"
import { join } from "path"
import { constants, copyFile, mkdir, readFile, rename, writeFile } from "fs/promises"
import { parseCronExpression, computeNextCronRun, findLatestCronRun } from "./cron-expr"
import { Log } from "@opencode-ai/core/util"
import { withFileMutex } from "./file-mutex"
import { SharedMap } from "./shared-map"

const log = Log.create({ service: "cron-task" })

export const CronTask = Schema.Struct({
  id: Schema.String,
  cron: Schema.String,
  prompt: Schema.String,
  name: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  createdAt: Schema.Number,
  lastFiredAt: Schema.optional(Schema.Number),
  recurring: Schema.optional(Schema.Boolean),
  permanent: Schema.optional(Schema.Boolean),
  kind: Schema.optional(Schema.Literal("loop")),
  /** Hordecode-own: a loop's clamped re-arm delay, for display ("every 60s"); the cron field holds UTC fire fields. */
  intervalSeconds: Schema.optional(Schema.Number),
  createdBySessionId: Schema.optional(Schema.String),
  createdByPid: Schema.optional(Schema.Number),
  createdByProcStart: Schema.optional(Schema.Number),
  durable: Schema.optional(Schema.Boolean),
  agentId: Schema.optional(Schema.String),
  shell: Schema.optional(Schema.String),
  attempts: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  retryAt: Schema.optional(Schema.Number),
  failedAt: Schema.optional(Schema.Number),
  missedCount: Schema.optional(Schema.Number),
  lastMissedAt: Schema.optional(Schema.Number),
})
export type CronTask = Schema.Schema.Type<typeof CronTask>

export const getCronFilePath = (dir?: string) =>
  join(dir ?? process.cwd(), ".hordecode", "scheduled_tasks.json")

const isValidTask = (t: unknown): t is CronTask => {
  if (!t || typeof t !== "object") return false
  const r = t as Record<string, unknown>
  if (typeof r.id !== "string") return false
  if (typeof r.cron !== "string") return false
  if (typeof r.prompt !== "string") return false
  if (typeof r.createdAt !== "number") return false
  if (parseCronExpression(r.cron) === null) return false
  return true
}

const logDebugDropped = (phase: "read" | "write", t: unknown) => {
  const id = (t as { id?: unknown })?.id
  log.debug("dropped malformed cron task", {
    phase,
    id: typeof id === "string" ? id : "<unknown>",
  })
}

// Strip ONLY truly runtime-only fields before writing to disk. `durable` was
// previously stripped here too, which silently corrupted the on-disk shape:
// a task written with `durable: true` round-tripped as `durable: undefined`,
// and the scheduler's cleanup branch (which checks `task.durable === true`)
// then mis-routed durable one-shots through the session-store removal path,
// leaving them on disk to re-fire every tick. `agentId` stays runtime-only
// (teammate crons are session-scoped by design).
const stripRuntime = (t: CronTask): CronTask => {
  const out: Record<string, unknown> = { ...t }
  delete out.agentId
  return out as CronTask
}

// Hordecode-own: an unparsable file used to read as [] and the next write erased every task;
// a plain writeFile could leave a cut file after a crash or a full disk. Damaged files are copied aside with a warning,
// and writes go through a temp file and rename. MiMo 0.1.11 cron-task.ts:87 reads and writes in place.
const parseTaskFile = async (file: string, raw: string) => {
  try {
    return JSON.parse(raw) as { tasks?: unknown[] }
  } catch (error) {
    // The owner reads this file on every 1 s tick, so the copy is named by content: one damaged state leaves one copy
    // and one warning (a time-stamped name left a new file every second).
    const keep = `${file}.damaged-${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`
    const kept = await copyFile(file, keep, constants.COPYFILE_EXCL).then(
      () => true,
      () => false,
    )
    if (kept)
      log.warn("scheduled tasks file is damaged; copy kept, starting from an empty list", { keep, error: String(error) })
    return {} as { tasks?: unknown[] }
  }
}

const writeAtomic = async (file: string, text: string) => {
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  await writeFile(temp, text)
  await rename(temp, file)
}

export const readCronTasks = (dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const raw = await readFile(getCronFilePath(dir), "utf-8").catch(() => null)
      if (raw === null) return [] as CronTask[]
      const parsed = await parseTaskFile(getCronFilePath(dir), raw)
      const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : []
      return tasks.filter((t): t is CronTask => {
        if (isValidTask(t)) return true
        logDebugDropped("read", t)
        return false
      })
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => [] as CronTask[]))

export const writeCronTasks = (tasks: CronTask[], dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const valid = tasks.filter((t) => {
        if (isValidTask(t)) return true
        logDebugDropped("write", t)
        return false
      })
      const path = getCronFilePath(dir)
      await mkdir(join(path, ".."), { recursive: true })
      await writeAtomic(path, JSON.stringify({ tasks: valid.map(stripRuntime) }, null, 2))
    },
    catch: (e) => new Error(`writeCronTasks: ${e}`),
  })

const fileLock = Semaphore.makeUnsafe(1)

/** Reads the durable jobs, changes them and writes them back as one step, so jobs saved together are all kept. */
export const updateCronTasks = (change: (tasks: CronTask[]) => CronTask[] | undefined, dir?: string) =>
  fileLock.withPermits(1)(
    withFileMutex(
      getCronFilePath(dir),
      Effect.gen(function* () {
        const next = change(yield* readCronTasks(dir))
        if (!next) return
        yield* writeCronTasks(next, dir)
        return next
      }),
    ).pipe(Effect.uninterruptible),
  )

const store = SharedMap.make<CronTask>({
  key: (t) => t.id,
  read: (dir) => readSessionCronTasks(dir).pipe(Effect.map((tasks) => tasks.map((t) => ({ ...t, durable: false })))),
  write: (tasks, dir) => writeSessionCronTasks(tasks, dir),
  file: (dir) => getSessionCronFilePath(dir),
})

export const addSessionCronTask = (t: CronTask) => store.set({ ...t, durable: false })
export const getSessionCronTasks = (): CronTask[] => [...store.items.values()]
export const removeSessionCronTasks = (ids: string[]) => ids.forEach(store.remove)
export const clearSessionCronTasks = store.clear

// --- durable file-backed bridge for session-scoped jobs ---
// Reuses the same JSON shape as durable jobs but in a separate file so
// session jobs survive restart and are visible cross-process. File is
// atomic-written via tmp+rename to avoid partial writes under concurrent
// readers. This is the minimal reuse of the existing durable mechanism:
// same validation, same stripRuntime, just a different path.
export const getSessionCronFilePath = (dir?: string) =>
  join(dir ?? process.cwd(), ".hordecode", "session_scheduled_tasks.json")

export const readSessionCronTasks = (dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const raw = await readFile(getSessionCronFilePath(dir), "utf-8").catch(() => null)
      if (raw === null) return [] as CronTask[]
      const parsed = await parseTaskFile(getSessionCronFilePath(dir), raw)
      const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : []
      return tasks.filter((t): t is CronTask => {
        if (isValidTask(t)) return true
        logDebugDropped("read", t)
        return false
      })
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => [] as CronTask[]))

export const writeSessionCronTasks = (tasks: CronTask[], dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const valid = tasks.filter((t) => {
        if (isValidTask(t)) return true
        logDebugDropped("write", t)
        return false
      })
      const path = getSessionCronFilePath(dir)
      await mkdir(join(path, ".."), { recursive: true })
      await writeAtomic(path, JSON.stringify({ tasks: valid.map(stripRuntime) }, null, 2))
    },
    catch: (e) => new Error(`writeSessionCronTasks: ${e}`),
  })

export const persistSessionStore = store.persist
export const syncSessionStoreFromFile = store.sync
/** The file's jobs with this process's unsaved changes on top. */
export const withPendingSessionTasks = store.overlay

export const MISSED_CATCH_UP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export type MissedRecurringRun =
  | { task: CronTask; missedAt: number; withinWindow: true }
  | { task: CronTask; missedAt: null; withinWindow: false }

export const findMissedRecurringRuns = (
  tasks: CronTask[],
  now: number,
  windowMs = MISSED_CATCH_UP_WINDOW_MS,
): MissedRecurringRun[] =>
  tasks.flatMap((t): MissedRecurringRun[] => {
    if (t.recurring !== true || t.kind === "loop") return []
    if (t.failedAt !== undefined) return []
    if (t.retryAt !== undefined && t.retryAt > now) return []
    if (t.createdAt > now) return []
    const anchor = t.lastFiredAt ?? t.createdAt
    const windowStart = now - windowMs
    const latest = findLatestCronRun(
      t.cron,
      new Date(now),
      new Date(Math.max(anchor + 1, windowStart)),
      t.timezone,
    )
    if (latest !== null) return [{ task: t, missedAt: latest.getTime(), withinWindow: true }]
    if (anchor >= windowStart) return []
    return [{ task: t, missedAt: null, withinWindow: false }]
  })

export const findMissedTasks = (tasks: CronTask[], now: number): CronTask[] =>
  tasks.filter((t) => {
    if (t.recurring) return false
    if (t.failedAt !== undefined) return false
    if (t.retryAt !== undefined && t.retryAt > now) return false
    if (t.createdAt > now) return false
    const anchor = new Date(t.lastFiredAt ?? t.createdAt)
    const next = computeNextCronRun(t.cron, anchor, t.timezone)
    if (next === null) return false
    return next.getTime() <= now
  })

export const markCronTasksFired = (ids: string[], firedAt: number, dir?: string) =>
  updateCronTasks((tasks) => tasks.map((t) => (ids.includes(t.id) ? { ...t, lastFiredAt: firedAt } : t)), dir)
