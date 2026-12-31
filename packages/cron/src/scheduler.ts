import { Cause, Context, Effect, Layer } from "effect"
import { randomUUID } from "crypto"
import { Log } from "@opencode-ai/core/util"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { createIdleScanGate } from "./idle-scan"
import {
  type CronTask,
  type MissedRecurringRun,
  readCronTasks,
  updateCronTasks,
  getSessionCronTasks,
  addSessionCronTask,
  removeSessionCronTasks,
  readSessionCronTasks,
  persistSessionStore,
  syncSessionStoreFromFile,
  withPendingSessionTasks,
  findMissedRecurringRuns,
  findMissedTasks,
} from "./cron-task"
import {
  type JitterConfig,
  DEFAULT_JITTER,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from "./cron-jitter"
import { LOCK_HEARTBEAT_MS, refreshSchedulerLock, tryAcquireSchedulerLock, releaseSchedulerLock } from "./cron-lock"
import * as LoopState from "./loop-state"

const HOUR_MS = 60 * 60 * 1000

/** Every failure of a task that runs hourly or less often; else the first three in a row, then the 4th, 8th, 16th ... */
export function failureNoticeDue(attempts: number, untilNext: number) {
  return untilNext >= HOUR_MS - 60_000 || attempts <= 3 || (attempts & (attempts - 1)) === 0
}

const log = Log.create({ service: "scheduler" })

export type LoopEndedReason =
  | "gate_off"
  | "model_stopped"
  | "aged_out"
  | "user_abort"
  | "budget"
  | "error"

export type LoopEndedEvent = {
  reason: LoopEndedReason
  prompt: string
}

export type FireOutcome = { ok: true } | { ok: false; reason: string; stopLoop?: boolean }
export type FireResult = void | FireOutcome | Promise<void | FireOutcome>
// Cron failure notice kinds.
// Hordecode: notice times are read by a person, so they print in local time with the zone offset
// ("2026-12-24 14:05 -08:00"), not UTC ISO.
export function localTime(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0")
  const off = -d.getTimezoneOffset()
  const zone = `${off >= 0 ? "+" : "-"}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ${zone}`
}

export type CronNoticeKind = "retry" | "disabled" | "missed" | "catch_up" | "loop_stopped" | "tick_error" | "settle_failed" | "start_failed"
export type CronNotice = { kind: CronNoticeKind; taskId: string; message: string }

export const DEFAULT_FIRE_ATTEMPTS = 3
export const DEFAULT_RETRY_BACKOFF_MS = [60_000, 300_000, 900_000]

export type StartOpts = {
  workspaceRoot: string
  sessionID: string
  isLoading: () => boolean
  isKilled: () => boolean
  onFire: (task: CronTask) => unknown
  onLoopEnded: (e: LoopEndedEvent) => void
  onNotice?: (notice: CronNotice) => void
  // Hordecode: called after a fire settled (success or failure), so a UI can refresh next run / last result.
  onSettled?: (taskId: string) => void
  retryAttempts?: number
  retryBackoffMs?: number[]
  /**
   * Fires when the model successfully re-arms a loop via `armLoop` from a
   * model-driven turn.
   */
  onArmLoop?: (prompt: string) => void
  dir?: string
  /** When this returns false, due tasks are held without settling until a later start/tick. */
  canFire?: () => boolean
  jitterConfig?: JitterConfig
}

export type NewCronTask = {
  session_id: string
  cron: string
  prompt: string
  name?: string
  timezone?: string
  recurring: boolean
  durable: boolean
  // Recurring jobs without permanent are removed 7 days after creation (recurringMaxAgeMs).
  permanent?: boolean
  kind?: "loop"
  shell?: string
}

export type ListFilter = {
  session_id?: string
  kind?: "cron" | "loop"
  durable_only?: boolean
}

export type ArmLoopInput = {
  prompt: string
  delay_seconds: number
  reason_length: number
  /**
   * Human-readable name for the loop job (shown in listings).
   */
  name?: string
  /** Shell command to execute instead of sending the prompt text. */
  shell?: string
  session_id?: string
}

export type ArmLoopResult = {
  /** Id of the armed loop task, usable with cron get/delete/rename/setName. */
  id: string
  scheduledFor: number
  clampedDelaySeconds: number
  wasClamped: boolean
  supersededCount: number
}

export interface Interface {
  readonly start: (opts: StartOpts) => Effect.Effect<void>
  readonly stop: () => Effect.Effect<void>
  readonly add: (task: NewCronTask) => Effect.Effect<CronTask>
  readonly remove: (id: string, opts?: { session_id?: string }) => Effect.Effect<boolean>
  readonly rename: (id: string, prompt: string, opts?: { session_id?: string }) => Effect.Effect<boolean>
  readonly setName: (id: string, name: string, opts?: { session_id?: string }) => Effect.Effect<boolean>
  readonly list: (filter: ListFilter) => Effect.Effect<Array<CronTask & { nextRunAt?: number }>>
  readonly get: (id: string, opts?: { session_id?: string }) => Effect.Effect<CronTask | null>
  readonly armLoop: (input: ArmLoopInput) => Effect.Effect<ArmLoopResult | null>
  readonly endLoop: (prompt: string, reason: LoopEndedReason) => Effect.Effect<void>
  readonly nextFireTime: () => Effect.Effect<number | null>
  /** The session the scheduler is currently bound to; null before any start. */
  readonly activeSessionID: () => Effect.Effect<string | null>
  /**
   * Test-only seam: runs one iteration of the same tick body the setInterval
   * driver calls, synchronously inside the caller's Effect. Production code
   * does not call this -- it exists so the end-to-end smoke test can drive a
   * fire without waiting on the 1s tick cadence or smuggling in a fake clock.
   *
   * Honors the same gates as the live tick: returns early when not started,
   * killed, or loading.
   */
  readonly tickOnce: () => Effect.Effect<void>
}

export class Scheduler extends Context.Service<Scheduler, Interface>()("@opencode-ai/cron/Scheduler") {}

type Runtime = {
  opts: StartOpts
  cfg: JitterConfig
  inFlight: Set<string>
  nextFireAt: Map<string, number>
  isOwner: boolean
  isBoot?: boolean
}

/** How often a scheduler without the directory lock asks for it again. */
export const OWNER_RETRY_MS = 30_000

const newId = () => randomUUID().replace(/-/g, "").slice(0, 8)

const isThenable = (value: unknown): value is Promise<unknown> =>
  typeof (value as { then?: unknown } | null | undefined)?.then === "function"

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const taskLabel = (task: CronTask) => task.name || task.prompt.slice(0, 60)

const normalizeOutcome = (raw: unknown): FireOutcome => {
  if (raw && typeof raw === "object" && "ok" in raw) return raw as FireOutcome
  return { ok: true }
}

const makeImpl = (): Interface => {
  let rt: Runtime | null = null
  let bootSkipLogged = false
  let lastHeartbeat = Date.now()
  let lastOwnerTry = Date.now()
  const skippedSessionTasks = new Set<string>()

  // Boot-time rt -- keeps tick loop alive before any session or prompt.
  // Lock is not acquired at boot (isOwner=false) so the tick scans only
  // in-memory session tasks (empty). start() upgrades this to a real rt
  // when a session bridge wires up callbacks and acquires the lock.
  rt = {
    opts: {
      workspaceRoot: "",
      sessionID: "boot",
      isLoading: () => false,
      isKilled: () => false,
      onFire: (_task: CronTask) => void 0,
      onLoopEnded: (_e: LoopEndedEvent) => void 0,
    },
    cfg: DEFAULT_JITTER,
    inFlight: new Set(),
    nextFireAt: new Map(),
    isOwner: false,
    isBoot: true,
  }

  const getEffectiveSessionTasks = Effect.gen(function* () {
    const dir = rt?.opts.dir
    const mem = getSessionCronTasks()
    const persisted = yield* readSessionCronTasks(dir).pipe(Effect.orElseSucceed(() => [] as CronTask[]))
    if (persisted.length === 0) return mem
    // The file is the source of truth, with this process's unsaved adds and removals on top.
    const byId = new Map(withPendingSessionTasks(persisted).map((x) => [x.id, x]))
    for (const x of mem) if (!byId.has(x.id)) byId.set(x.id, x)
    return [...byId.values()]
  })

  const allTasks = Effect.gen(function* () {
    const session = yield* getEffectiveSessionTasks
    if (!rt || !rt.isOwner) return session
    const file = yield* readCronTasks(rt.opts.dir)
    return [...file, ...session]
  })

  const computeNextFireFor = (task: CronTask, anchor: number, cfg: JitterConfig): number => {
    const fn = task.recurring ? jitteredNextCronRunMs : oneShotJitteredNextCronRunMs
    return fn(task.cron, anchor, task.id, cfg, task.timezone) ?? Number.POSITIVE_INFINITY
  }

  const patchTask = (rtRef: Runtime, task: CronTask, isFileTask: boolean, patch: Partial<CronTask>) =>
    Effect.gen(function* () {
      const updated = { ...task, ...patch } as CronTask
      for (const key of Object.keys(patch)) {
        if ((patch as Record<string, unknown>)[key] === undefined) delete (updated as Record<string, unknown>)[key]
      }
      if (isFileTask) {
        yield* updateCronTasks(
          (cur) => (cur.some((t) => t.id === task.id) ? cur.map((t) => (t.id === task.id ? updated : t)) : undefined),
          rtRef.opts.dir,
        ).pipe(Effect.orElseSucceed(() => undefined))
        return
      }
      removeSessionCronTasks([task.id])
      addSessionCronTask(updated)
      yield* persistSessionStore(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
    })

  const settleFailure = (
    rtRef: Runtime,
    task: CronTask,
    isFileTask: boolean,
    failure: { reason: string; stopLoop?: boolean },
    now: number,
  ) =>
    Effect.gen(function* () {
      const reason = failure.reason || "fire failed"
      const attempts = (task.attempts ?? 0) + 1
      const maxAttempts = Math.max(1, rtRef.opts.retryAttempts ?? DEFAULT_FIRE_ATTEMPTS)
      const backoff = rtRef.opts.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS
      const delay = backoff.length > 0 ? backoff[Math.min(attempts - 1, backoff.length - 1)]! : 60_000
      const label = taskLabel(task)
      const emit = (kind: CronNoticeKind, message: string) =>
        Effect.sync(() => rtRef.opts.onNotice?.({ kind, taskId: task.id, message }))

      if (task.kind === "loop") {
        // Re-armed during the failed fire (same id, newer createdAt): the new arm owns the schedule.
        if (!isFileTask && getSessionCronTasks().some((t) => t.id === task.id && t.createdAt !== task.createdAt)) return
        if (failure.stopLoop || attempts >= maxAttempts) {
          rtRef.nextFireAt.delete(task.id)
          if (isFileTask) {
            yield* updateCronTasks((cur) => cur.filter((t) => t.id !== task.id), rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          } else {
            removeSessionCronTasks([task.id])
            yield* persistSessionStore(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          }
          LoopState.deleteLoopState(task.createdBySessionId, task.prompt)
          yield* LoopState.persistLoopState(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          rtRef.opts.onLoopEnded({ reason: "error", prompt: task.prompt })
          yield* emit("loop_stopped", `Scheduled loop "${label}" stopped: ${reason}.`)
          return
        }
        const retryAt = now + delay
        rtRef.nextFireAt.set(task.id, retryAt)
        yield* patchTask(rtRef, task, isFileTask, { attempts, lastError: reason, retryAt })
        yield* emit(
          "retry",
          `Scheduled task "${label}" failed: ${reason}. It will retry at ${localTime(retryAt)} (attempt ${attempts}/${maxAttempts}).`,
        )
        return
      }

      if (task.recurring === true) {
        const next = computeNextFireFor(task, now, rtRef.cfg)
        rtRef.nextFireAt.set(task.id, next)
        yield* patchTask(rtRef, task, isFileTask, {
          attempts,
          missedCount: (task.missedCount ?? 0) + 1,
          lastMissedAt: now,
          lastError: reason,
        })
        const nextText = Number.isFinite(next) ? localTime(next) : "unchanged"
        // A task that runs every few minutes and always fails would post a notice each time; the task list keeps every count.
        if (!failureNoticeDue(attempts, next - now)) return
        const row = attempts > 1 ? ` (${attempts} times in a row)` : ""
        yield* emit("missed", `Scheduled task "${label}" failed${row}: ${reason}. Next run at ${nextText}.`)
        return
      }

      if (attempts >= maxAttempts) {
        rtRef.nextFireAt.delete(task.id)
        yield* patchTask(rtRef, task, isFileTask, { attempts, lastError: reason, failedAt: now, retryAt: undefined })
        yield* emit("disabled", `Scheduled task "${label}" disabled after ${attempts} failures.`)
        return
      }

      const retryAt = now + delay
      rtRef.nextFireAt.set(task.id, retryAt)
      yield* patchTask(rtRef, task, isFileTask, { attempts, lastError: reason, retryAt })
      yield* emit(
        "retry",
        `Scheduled task "${label}" failed: ${reason}. It will retry at ${localTime(retryAt)} (attempt ${attempts}/${maxAttempts}).`,
      )
    })

  const settleSuccess = (rtRef: Runtime, task: CronTask, isFileTask: boolean, now: number) =>
    Effect.gen(function* () {
      const aged =
        task.recurring === true && task.permanent !== true && now - task.createdAt >= rtRef.cfg.recurringMaxAgeMs

      if (task.kind === "loop") {
        const state = LoopState.getLoopState(task.createdBySessionId, task.prompt)
        const delay = state?.clampedDelaySeconds ?? 60
        const agedLoop = !!state && now - state.startedAt >= rtRef.cfg.recurringMaxAgeMs
        if (agedLoop || !state) {
          rtRef.nextFireAt.delete(task.id)
          if (isFileTask) {
            yield* updateCronTasks((cur) => cur.filter((t) => t.id !== task.id), rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          } else {
            removeSessionCronTasks([task.id])
            yield* persistSessionStore(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          }
          if (state) {
            LoopState.deleteLoopState(task.createdBySessionId, task.prompt)
            yield* LoopState.persistLoopState(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          }
          if (agedLoop) rtRef.opts.onLoopEnded({ reason: "aged_out", prompt: task.prompt })
          return
        }
        // A model-driven re-arm replaces this task (same id, newer createdAt) and
        // reschedules the loop while the turn is running; do not overwrite that newer state.
        const existingSession = (yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))).find(
          (t) => t.id === task.id,
        )
        if (existingSession && existingSession.createdAt !== task.createdAt) return
        const curFile = isFileTask ? yield* readCronTasks(rtRef.opts.dir) : []
        const fileIndex = curFile.findIndex((t) => t.id === task.id)
        if (!existingSession && fileIndex < 0) return
        const target = new Date(now + delay * 1000)
        target.setUTCSeconds(0, 0)
        if (target.getTime() <= now) target.setUTCMinutes(target.getUTCMinutes() + 1)
        const newCron = `${target.getUTCMinutes()} ${target.getUTCHours()} * * *`
        if (existingSession) {
          removeSessionCronTasks([task.id])
          addSessionCronTask({
            ...existingSession,
            cron: newCron,
            lastFiredAt: now,
            attempts: 0,
            lastError: undefined,
            retryAt: undefined,
          })
          yield* persistSessionStore(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        } else if (fileIndex >= 0) {
          const patch = { cron: newCron, lastFiredAt: now, attempts: 0, lastError: undefined, retryAt: undefined }
          yield* updateCronTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, ...patch } : t)), rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        }
        rtRef.nextFireAt.set(task.id, target.getTime())
        LoopState.setLoopState({ ...state, lastScheduledFor: target.getTime() })
        yield* LoopState.persistLoopState(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        return
      }

      if (task.recurring === true && !aged) {
        rtRef.nextFireAt.set(task.id, computeNextFireFor(task, now, rtRef.cfg))
        yield* patchTask(rtRef, task, isFileTask, {
          attempts: 0,
          lastError: undefined,
          retryAt: undefined,
          failedAt: undefined,
          ...(isFileTask ? { lastFiredAt: now } : {}),
        })
        return
      }

      rtRef.nextFireAt.delete(task.id)
      if (isFileTask) {
        yield* updateCronTasks((cur) => cur.filter((t) => t.id !== task.id), rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      } else {
        removeSessionCronTasks([task.id])
        yield* persistSessionStore(rtRef.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      }
      if (aged) rtRef.opts.onLoopEnded({ reason: "aged_out", prompt: task.prompt })
    })

  // Settle failure notice once per task.
  const settleFailed = new Set<string>()
  const emitSettleFailed = (rtRef: Runtime, taskId: string) =>
    Effect.suspend(() => {
      if (settleFailed.has(taskId)) return Effect.void
      settleFailed.add(taskId)
      return Effect.sync(() =>
        rtRef.opts.onNotice?.({ kind: "settle_failed", taskId, message: "Cron task settle failed; retrying" }),
      ).pipe(Effect.ignore)
    })

  const settleFire = (rtRef: Runtime, task: CronTask, isFileTask: boolean, raw: unknown) =>
    Effect.gen(function* () {
      if (rt !== rtRef || rtRef.isBoot) return
      const outcome = normalizeOutcome(raw)
      // Clear settle failure state when settle completes.
      const now = Date.now()
      if (outcome.ok) {
        yield* settleSuccess(rtRef, task, isFileTask, now)
      } else {
        yield* settleFailure(rtRef, task, isFileTask, outcome, now)
      }
      settleFailed.delete(task.id)
      yield* Effect.sync(() => rtRef.opts.onSettled?.(task.id)).pipe(Effect.ignore)
    })

  const tickBody = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!rt) return
      if (rt.isBoot) {
        // The boot placeholder ticks once per second until start() installs a real runtime; a
        // headless `horde serve` with no session never calls start(), so say this once, not every tick.
        if (!bootSkipLogged) {
          bootSkipLogged = true
          log.info("cron tick skipped: boot runtime not yet replaced; start() has not been called yet")
        }
        return
      }
      if (rt.opts.isKilled()) return
      if (rt.opts.isLoading()) return
      if (rt.opts.canFire && !rt.opts.canFire()) return

      // Lock heartbeat: hosts without /proc judge a lock by its age, so the owner keeps it fresh and steps
      // down when another scheduler has taken the lock over.
      if (rt.isOwner && Date.now() - lastHeartbeat >= LOCK_HEARTBEAT_MS) {
        lastHeartbeat = Date.now()
        if (!(yield* refreshSchedulerLock({ dir: rt.opts.dir }))) {
          log.warn("cron lock is no longer held by this process; file tasks stop firing here")
          rt.isOwner = false
          lastOwnerTry = Date.now()
        }
      }

      // Hordecode-own: MiMo 0.1.11 cron/scheduler.ts:236 asks for the lock only at start, so when the owning horde
      // closed, file tasks stopped until another one started in the directory. Cost: one small file read per retry.
      if (!rt.isOwner && Date.now() - lastOwnerTry >= OWNER_RETRY_MS) {
        lastOwnerTry = Date.now()
        const current = rt
        if (yield* tryAcquireSchedulerLock({ dir: current.opts.dir })) {
          // The previous owner advanced these tasks on disk; plan them again from there.
          for (const task of yield* readCronTasks(current.opts.dir)) current.nextFireAt.delete(task.id)
          lastHeartbeat = Date.now()
          current.isOwner = true
          log.info("cron lock taken over; file tasks fire here now", { dir: current.opts.dir })
        }
      }

      // Cross-process bridge: pull session tasks + loop state written by peers.
      // Best-effort, never fails the tick.
      yield* syncSessionStoreFromFile(rt.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      yield* LoopState.syncLoopStateFromFile(rt.opts.dir).pipe(Effect.orElseSucceed(() => undefined))

      const sessionTasks = yield* getEffectiveSessionTasks
      const sessionIds = new Set(sessionTasks.map((t) => t.id))
      const fileTasks = rt.isOwner ? yield* readCronTasks(rt.opts.dir) : []
      const tasks = [...fileTasks, ...sessionTasks]
      idleScan.record(tasks.length)
      const now = Date.now()

      // Tick-local latch. Once a task fires this tick, break out and let the
      // next 1s tick handle the rest. The earlier `if (rt.opts.isLoading())`
      // check was insufficient: isLoading() reads handle.loading from the
      // cron-bridge, which only flips inside an async bus-subscription
      // callback triggered by the injection's `busy` event. onFire itself is
      // fire-and-forget (dynamic import().then(...)), so the second iteration
      // of this loop runs before any microtask can update handle.loading.
      // The synchronous latch prevents same-tick double-fire deterministically.
      let firedThisTick = false

      for (const task of tasks) {
        if (firedThisTick) break
        if (rt.opts.isLoading()) break
        if (rt.opts.isKilled()) break
        if (rt.inFlight.has(task.id)) continue

        // Routing is by identity (file vs session origin), not by the `durable`
        // field: tasks written to disk before the stripRuntime fix may have
        // `durable: undefined` even though they live on disk. Looking up
        // session-store membership is the durable-only-on-disk signal we can
        // actually trust.
        const isFileTask = !sessionIds.has(task.id)

        // A session-scoped task belongs to the session that created it. The
        // session store is a directory file shared by every process, so
        // without this check every horde process in the directory fires every
        // task. Skipped tasks stay on disk (dormant) and re-attach when their
        // creator becomes the active session again. Durable file tasks are not
        // filtered.
        if (!isFileTask && task.createdBySessionId !== rt.opts.sessionID) {
          if (!skippedSessionTasks.has(task.id)) {
            skippedSessionTasks.add(task.id)
            log.debug("session task skipped: creator is not the current session", {
              taskId: task.id,
              creator: task.createdBySessionId ?? null,
              current: rt.opts.sessionID,
            })
          }
          continue
        }

        if (task.failedAt !== undefined) continue
        if (!rt.nextFireAt.has(task.id)) {
          const anchor = task.lastFiredAt ?? task.createdAt
          rt.nextFireAt.set(task.id, task.retryAt ?? computeNextFireFor(task, anchor, rt.cfg))
        }

        const due = rt.nextFireAt.get(task.id) ?? Number.POSITIVE_INFINITY
        if (now < due) continue

        // Claim the task before firing. A promise-returning onFire settles
        // asynchronously; inFlight stays set until acceptance/failure is
        // recorded, and the task is advanced or deleted only in settleFire.
        // A throwing sync onFire still fails the tick and releases inFlight.
        rt.inFlight.add(task.id)
        let handedOff = false
        try {
          const raw = rt.opts.onFire(task)
          firedThisTick = true
          if (isThenable(raw)) {
            handedOff = true
            const rtRef = rt
            yield* Effect.forkDetach(
              Effect.tryPromise({
                try: () => Promise.resolve(raw),
                catch: (error) => ({ ok: false as const, reason: reasonOf(error) }),
              }).pipe(
                Effect.map(normalizeOutcome),
                Effect.flatMap((outcome) => settleFire(rtRef, task, isFileTask, outcome)),
                Effect.catchCause((cause) =>
                  // Note settle failure once per task.
                  emitSettleFailed(rtRef, task.id).pipe(
                    Effect.andThen(
                      Effect.sync(() => log.warn("cron fire settle failed", { taskId: task.id, error: String(cause) })),
                    ),
                  ),
                ),
                Effect.ensuring(
                  Effect.sync(() => {
                    rtRef.inFlight.delete(task.id)
                  }),
                ),
              ),
            )
            continue
          }
          yield* settleFire(rt, task, isFileTask, raw)
        } finally {
          if (!handedOff) rt?.inFlight.delete(task.id)
        }
      }
    })

  // Single-flight: a tick that outlives the 1s interval (slow onFire or store
  // I/O) must not overlap the next ticker callback or a manual tickOnce(). The
  // flag is set synchronously when the effect starts, before its first async
  // yield, and cleared when the tick completes or fails.
  // Mimocode scheduler.ts:266-274 has no equivalent guard.
  let tickRunning = false
  // One tick_error notice per failure streak.
  let tickFailureNoted = false
  let startFailureNoted = false
  const tick = (): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (tickRunning) return Effect.void
      tickRunning = true
      return tickBody().pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            tickFailureNoted = false
          }),
        ),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
          const current = rt
          if (!tickFailureNoted && current) {
            tickFailureNoted = true
            current.opts.onNotice?.({
              kind: "tick_error",
              taskId: current.opts.sessionID,
              message: "Cron scheduler tick failed; retrying",
            })
          }
          return Effect.failCause(cause)
        }),
        Effect.ensuring(
          Effect.sync(() => {
            tickRunning = false
          }),
        ),
      )
    })

  let tickInterval: ReturnType<typeof setInterval> | undefined

  // While a scan found no task, only every fifth tick scans again; anything that can add a task wakes it.
  const idleScan = createIdleScanGate(5)
  const wake = idleScan.wake

  const runTick = () => {
    if (!rt) return
    if (!idleScan.shouldScan()) return
    Effect.runPromise(tick()).catch((e) => {
      log.warn("tick error", { error: String(e) })
    })
  }

  tickInterval = setInterval(runTick, 1000)

  const start: Interface["start"] = (opts) =>
    Effect.gen(function* () {
      wake()
      if (!tickInterval) tickInterval = setInterval(runTick, 1000)
      //  ordered re-entry. The previous `if (rt && !rt.isBoot) return`
      // silently no-op'd every same-dir re-start, which dropped the new
      // caller's onFire/onLoopEnded callbacks (cross-session callback leak)
      // and skipped hydrate + missed-task backfill (silent task-loss on
      // disk). Replace with explicit same-dir upgrade and different-dir
      // ordered transition; both fall through to the hydrate + backfill
      // block so re-starts always re-run recovery. Effect-yielded
      // transition, not a sleep.
      if (rt && !rt.isBoot) {
        if (rt.opts.dir === opts.dir) {
          // Same dir: upgrade callbacks in place. Keep lock + tick
          // interval so we don't release/re-acquire the same dir's lock
          // on every concurrent startCronForSession call.
          rt.opts = opts
          rt.cfg = opts.jitterConfig ?? rt.cfg
          log.info("scheduler.start.upgrade", {
            sessionID: opts.sessionID,
            previousSessionID: rt.opts.sessionID,
            dir: opts.dir,
          })
        } else {
          // Different dir: ordered transition. Release the previous
          // dir's lock, then null `rt` so the fresh-init branch below
          // rebuilds it. The shared tick interval stays: it reads `rt`, and
          // the line that arms it has already run, so clearing it here left a
          // server started in one folder with no ticks for a session in
          // another. Hordecode-own: MiMo 0.1.11 cron/scheduler.ts:272 has one
          // scheduler per folder.
          const prevDir = rt.opts.dir
          if (rt.isOwner && prevDir) {
            yield* releaseSchedulerLock({ dir: prevDir }).pipe(
              Effect.orElseSucceed(() => undefined),
            )
          }
          rt = null
          log.info("scheduler.start.transition", { fromDir: prevDir, toDir: opts.dir })
        }
      }
      const cfg = opts.jitterConfig ?? DEFAULT_JITTER
      //  only preserve `isOwner` when the existing rt is a real,
      // post-boot runtime that already owns the dir's lock. The boot rt
      // (isBoot=true) intentionally never acquired the lock (see :161-175
      // -- the first start() must always go through `tryAcquireSchedulerLock`
      // to take ownership. A null rt (different-dir transition cleared it)
      // also must acquire fresh.
      const isOwner =
        rt && !rt.isBoot
          ? rt.isOwner
          : yield* tryAcquireSchedulerLock({ dir: opts.dir })
      if (rt && rt.isBoot) {
        // First real start: the boot rt (see :161-175) was just a placeholder
        // so the tick interval has somewhere to read `isBoot` from. Replace
        // it with a real owned-runtime record carrying the freshly-acquired
        // lock state. Subsequent re-starts on the same dir fall through to
        // the upgrade branch and never enter this `if`.
        rt = {
          opts,
          cfg,
          inFlight: new Set(),
          nextFireAt: new Map(),
          isOwner,
        }
      } else if (rt) {
        rt.opts = opts
        rt.cfg = cfg
      } else {
        // Different-dir transition cleared `rt` and the lock could not be
        // re-acquired. Build a non-owner runtime so ticks can still observe
        // the new opts (and `isOwner` is honestly false).
        rt = {
          opts,
          cfg,
          inFlight: new Set(),
          nextFireAt: new Map(),
          isOwner,
        }
      }
      lastOwnerTry = Date.now()
      log.info("scheduler.start", { sessionID: opts.sessionID, isOwner })
      // recovers them. Best-effort -- file may not exist on first run.
      yield* syncSessionStoreFromFile(opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      yield* LoopState.syncLoopStateFromFile(opts.dir).pipe(Effect.orElseSucceed(() => undefined))

      // PR #1479 bonus: surface durable one-shot tasks that fired-overdue
      // while the scheduler was down (e.g. machine off through a 9am
      // reminder). findMissedTasks was exported + unit-tested but had no
      // callers in src -- the documented catch-up behavior was dead code.
      // We only surface as the lock owner: a non-owner would double-emit
      // missed-task notifications if it later took over the lock.
      if (isOwner && rt && (!opts.canFire || opts.canFire())) {
        const rtRef = rt
        const all = yield* readCronTasks(opts.dir)
        const now = Date.now()
        const missed = findMissedTasks(all, now).filter((t) => !rtRef.inFlight.has(t.id))
        const recurringRuns = findMissedRecurringRuns(all, now)
        const staleRecurring = recurringRuns.filter((run) => !run.withinWindow && !rtRef.inFlight.has(run.task.id))
        if (staleRecurring.length > 0) {
          const staleIds = new Set(staleRecurring.map((run) => run.task.id))
          for (const run of staleRecurring) {
            rtRef.nextFireAt.set(run.task.id, computeNextFireFor(run.task, now, rtRef.cfg))
          }
          yield* updateCronTasks(
            (cur) => cur.map((task) => (staleIds.has(task.id) ? { ...task, lastFiredAt: now } : task)),
            opts.dir,
          ).pipe(Effect.orElseSucceed(() => undefined))
          log.info("missed_recurring_skipped", { count: staleRecurring.length, reason: "outside 7-day catch-up window" })
        }
        const catchUps = recurringRuns.filter(
          (run): run is Extract<MissedRecurringRun, { withinWindow: true }> =>
            run.withinWindow && !rtRef.inFlight.has(run.task.id),
        )
        // Hordecode: the catch-up notice is emitted when that job's fire actually starts. Fires run one
        // after another; announcing all of them up front wrote a note for a job a headless `run` exited before
        // firing, and the next start announced it again. A job not started keeps its missed state and is announced
        // once, by the start that fires it.
        const surfaced: { task: CronTask; announce?: string }[] = [
          ...missed.map((task) => ({ task })),
          ...catchUps.map((run) => ({
            task: run.task,
            announce: `Scheduled task "${taskLabel(run.task)}" missed its run at ${localTime(run.missedAt)}; running one catch-up now.`,
          })),
        ]
        const announce = (item: { task: CronTask; announce?: string }) => {
          if (item.announce) rtRef.opts.onNotice?.({ kind: "catch_up", taskId: item.task.id, message: item.announce })
        }
        for (let index = 0; index < surfaced.length; index++) {
          const task = surfaced[index]!.task
          rtRef.inFlight.add(task.id)
          let raw: unknown
          try {
            announce(surfaced[index]!)
            raw = opts.onFire(task)
          } catch (error) {
            rtRef.inFlight.delete(task.id)
            throw error
          }
          if (!isThenable(raw)) {
            yield* settleFire(rtRef, task, true, raw)
            rtRef.inFlight.delete(task.id)
            continue
          }
          const firstPromise = raw
          const deferred = surfaced.slice(index + 1)
          for (const next of deferred) rtRef.inFlight.add(next.task.id)
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              const first = yield* Effect.tryPromise({
                try: () => Promise.resolve(firstPromise),
                catch: (error) => ({ ok: false as const, reason: reasonOf(error) }),
              }).pipe(Effect.map(normalizeOutcome))
              yield* settleFire(rtRef, task, true, first).pipe(
                Effect.catchCause((cause) =>
                  // Note settle failure once per task.
                  emitSettleFailed(rtRef, task.id).pipe(
                    Effect.andThen(
                      Effect.sync(() =>
                        log.warn("cron catch-up settle failed", { taskId: task.id, error: String(cause) }),
                      ),
                    ),
                  ),
                ),
                Effect.ensuring(
                  Effect.sync(() => {
                    rtRef.inFlight.delete(task.id)
                  }),
                ),
              )
              for (const next of deferred) {
                if (rt !== rtRef) break
                let nextRaw: unknown
                try {
                  announce(next)
                  nextRaw = opts.onFire(next.task)
                } catch (error) {
                  nextRaw = { ok: false, reason: reasonOf(error) }
                }
                const outcome = isThenable(nextRaw)
                  ? yield* Effect.tryPromise({
                      try: () => Promise.resolve(nextRaw),
                      catch: (error) => ({ ok: false as const, reason: reasonOf(error) }),
                    }).pipe(Effect.map(normalizeOutcome))
                  : nextRaw
                yield* settleFire(rtRef, next.task, true, outcome).pipe(
                  Effect.catchCause((cause) =>
                    // Note settle failure once per task.
                    emitSettleFailed(rtRef, next.task.id).pipe(
                      Effect.andThen(
                        Effect.sync(() =>
                          log.warn("cron catch-up settle failed", { taskId: next.task.id, error: String(cause) }),
                        ),
                      ),
                    ),
                  ),
                  Effect.ensuring(
                    Effect.sync(() => {
                      rtRef.inFlight.delete(next.task.id)
                    }),
                  ),
                )
              }
            }),
          )
          break
        }
        if (surfaced.length > 0) log.info("missed_tasks_surfaced", { count: surfaced.length })
      }
      // One start_failed notice per failure streak.
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          startFailureNoted = false
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
        if (!startFailureNoted) {
          startFailureNoted = true
          opts.onNotice?.({
            kind: "start_failed",
            taskId: opts.sessionID,
            message: "Cron scheduler failed to start",
          })
        }
        return Effect.failCause(cause)
      }),
    )

  const stop: Interface["stop"] = () =>
    Effect.gen(function* () {
      if (!rt) return
      if (tickInterval) {
        clearInterval(tickInterval)
        tickInterval = undefined
      }
      const owned = rt.isOwner
      const dir = rt.opts.dir
      rt = null
      skippedSessionTasks.clear()
      if (owned) {
        yield* releaseSchedulerLock({ dir }).pipe(Effect.orElseSucceed(() => undefined))
      }
      log.info("scheduler.stop")
    })

  const add: Interface["add"] = (input) =>
    Effect.gen(function* () {
      wake()
      const id = newId()
      const created: CronTask = {
        id,
        cron: input.cron,
        prompt: input.prompt,
        ...(input.name ? { name: input.name } : {}),
        ...(input.timezone ? { timezone: input.timezone } : {}),
        createdAt: Date.now(),
        recurring: input.recurring,
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.session_id ? { createdBySessionId: input.session_id } : rt?.opts.sessionID ? { createdBySessionId: rt.opts.sessionID } : {}),
        durable: input.durable,
        ...(input.permanent ? { permanent: true } : {}),
        ...(input.shell ? { shell: input.shell } : {}),
      }

      yield* Effect.sync(() =>
        log.info("cron.schedule", {
          sessionID: input.session_id,
          cronId: id,
          cron: input.cron,
          durable: input.durable,
          kind: input.kind ?? "cron",
        }),
      ).pipe(Effect.orElseSucceed(() => undefined))

      if (input.durable) {
        const dir = rt?.opts.dir
        // Hordecode-own: a durable task that could not be saved is an error, not "scheduled".
        yield* updateCronTasks((cur) => [...cur, created], dir).pipe(Effect.orDie)
        return created
      }

      addSessionCronTask(created)
      yield* persistSessionStore(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      return created
    })

  // Internal helper: returns the task with this id, optionally restricted to
  // tasks that the named session created. PR #1479 finding #9: the cron tool
  // accepts --session on get/delete/rename but the scheduler ignored it;
  // any session could read/cancel another's job by id. When session_id is
  // supplied we now match on createdBySessionId before any action.
  const findById = (id: string, session_id?: string) =>
    Effect.gen(function* () {
      const dir = rt?.opts.dir
      const sessionTasks = yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))
      const file = rt ? yield* readCronTasks(dir) : []
      const all = [...file, ...sessionTasks]
      const t = all.find((x) => x.id === id)
      if (!t) return null
      if (session_id && t.createdBySessionId && t.createdBySessionId !== session_id) return null
      return t
    })

  const removeBy = (id: string, session_id?: string) =>
    Effect.gen(function* () {
      const target = yield* findById(id, session_id)
      if (!target) return false
      const dir = rt?.opts.dir
      const session = yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))
      const inSession = session.some((t) => t.id === id)
      if (inSession) {
        removeSessionCronTasks([id])
        yield* persistSessionStore(dir).pipe(Effect.orElseSucceed(() => undefined))
        if (rt) rt.nextFireAt.delete(id)
        return true
      }

      const file = yield* readCronTasks(dir)
      const next = file.filter((t) => t.id !== id)
      if (next.length === file.length) return false
      yield* updateCronTasks((cur) => cur.filter((t) => t.id !== id), dir).pipe(Effect.orElseSucceed(() => undefined))
      if (rt) rt.nextFireAt.delete(id)
      // When the last file task is removed, release the scheduler lock as well so an empty
      // task list never leaves a stale .cron-lock behind. releaseSchedulerLock only removes
      // a lock this process owns, so the call is idempotent.
      if (next.length === 0) {
        yield* releaseSchedulerLock({ dir }).pipe(Effect.orElseSucceed(() => undefined))
      }
      return true
    })

  const remove: Interface["remove"] = (id, opts) => removeBy(id, opts?.session_id)

  const rename: Interface["rename"] = (id, prompt, opts) =>
    Effect.gen(function* () {
      const target = yield* findById(id, opts?.session_id)
      if (!target) return false
      const dir = rt?.opts.dir
      const session = yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))
      const found = session.find((t) => t.id === id)
      if (found) {
        removeSessionCronTasks([id])
        addSessionCronTask({ ...found, prompt })
        yield* persistSessionStore(dir).pipe(Effect.orElseSucceed(() => undefined))
        return true
      }
      const file = yield* readCronTasks(dir)
      if (!file.some((t) => t.id === id)) return false
      yield* updateCronTasks((cur) => cur.map((t) => (t.id === id ? { ...t, prompt } : t)), dir).pipe(Effect.orElseSucceed(() => undefined))
      return true
    })

  // setName: like rename but updates only the display name, leaving the
  // prompt body untouched. Kept as a separate verb so `rename` keeps its
  // documented meaning (replace the prompt body) without ambiguity.
  const setName: Interface["setName"] = (id, name, opts) =>
    Effect.gen(function* () {
      const target = yield* findById(id, opts?.session_id)
      if (!target) return false
      const dir = rt?.opts.dir
      const session = yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))
      const found = session.find((t) => t.id === id)
      if (found) {
        removeSessionCronTasks([id])
        addSessionCronTask({ ...found, name })
        yield* persistSessionStore(dir).pipe(Effect.orElseSucceed(() => undefined))
        return true
      }
      const file = yield* readCronTasks(dir)
      if (!file.some((t) => t.id === id)) return false
      yield* updateCronTasks((cur) => cur.map((t) => (t.id === id ? { ...t, name } : t)), dir).pipe(Effect.orElseSucceed(() => undefined))
      return true
    })

  const list: Interface["list"] = (filter) =>
    Effect.gen(function* () {
      const dir = rt?.opts.dir
      const file = yield* readCronTasks(dir).pipe(Effect.orElseSucceed(() => [] as CronTask[]))
      const session = yield* getEffectiveSessionTasks.pipe(Effect.orElseSucceed(() => getSessionCronTasks()))
      const all = [
        ...file.map((t) => ({ ...t, durable: true as const })),
        ...session.map((t) => ({ ...t, durable: false as const })),
      ]
      return all
        // Hordecode: the scheduler's in-memory next fire time, so the sidebar can show the next run.
        // Before the first tick the map is still empty, so fall back to the tick's own rule (same anchor and jitter).
        .map((t) => {
          if (!rt || t.failedAt !== undefined) return t
          const next = rt.nextFireAt.get(t.id) ?? t.retryAt ?? computeNextFireFor(t, t.lastFiredAt ?? t.createdAt, rt.cfg)
          return Number.isFinite(next) ? { ...t, nextRunAt: next } : t
        })
        .filter((t) => {
        if (filter.session_id && t.createdBySessionId !== filter.session_id) return false
        if (filter.kind === "loop" && t.kind !== "loop") return false
        if (filter.kind === "cron" && t.kind === "loop") return false
        if (filter.durable_only && t.durable !== true) return false
        return true
      })
    })

  const get: Interface["get"] = (id, opts) => findById(id, opts?.session_id)

  const armLoop: Interface["armLoop"] = (input) =>
    Effect.gen(function* () {
      wake()
      yield* Effect.sync(() =>
        log.info("cron.schedule", {
          sessionID: input.session_id,
          kind: "loop",
          delay_seconds: input.delay_seconds,
        }),
      ).pipe(Effect.orElseSucceed(() => undefined))
      if (!rt || rt.opts.isKilled()) return null
      const creator = input.session_id ?? rt.opts.sessionID
      const cfg = rt?.cfg ?? DEFAULT_JITTER
      const now = Date.now()
      const existing = LoopState.getLoopState(creator, input.prompt, false)

      if (existing && now - existing.startedAt >= cfg.recurringMaxAgeMs) {
        // PR #1479 finding #5: clear any prior loop task and the LoopState
        // entry before returning null. Otherwise the previously-armed session
        // task keeps its live nextFireAt, fires once more, the model calls
        // armLoop again, and a fresh LoopState{startedAt:now} is created --
        // the max-age cap is defeated and the loop runs forever.
        const stalePrior = getSessionCronTasks().filter(
          (t) => t.kind === "loop" && t.prompt === input.prompt && t.createdBySessionId === creator,
        )
        if (stalePrior.length > 0) {
          removeSessionCronTasks(stalePrior.map((p) => p.id))
          yield* persistSessionStore(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
          if (rt) for (const p of stalePrior) rt.nextFireAt.delete(p.id)
        }
        LoopState.deleteLoopState(creator, input.prompt)
        yield* LoopState.persistLoopState(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        rt.opts.onLoopEnded({ reason: "aged_out", prompt: input.prompt })
        return null
      }

      const clamped = Math.max(60, Math.min(3600, input.delay_seconds))
      const wasClamped = clamped !== input.delay_seconds

      const target = new Date(now + clamped * 1000)
      target.setUTCSeconds(0, 0)
      if (target.getTime() <= now) target.setUTCMinutes(target.getUTCMinutes() + 1)

      const prior = getSessionCronTasks().filter(
        (t) => t.kind === "loop" && t.prompt === input.prompt && t.createdBySessionId === creator,
      )
      if (prior.length > 0) {
        removeSessionCronTasks(prior.map((p) => p.id))
        yield* persistSessionStore(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        if (rt) for (const p of prior) rt.nextFireAt.delete(p.id)
      }

      // Hordecode-own (departs from MiMo 0.1.12 cron scheduler armLoop, new id per re-arm): a re-arm keeps
      // the loop's id so an id the user copied from /loops stays valid across fires.
      const id = prior[0]?.id ?? newId()
      const cron = `${target.getUTCMinutes()} ${target.getUTCHours()} * * *`
      // PR #1479 finding #4: pin nextFireAt to the requested target so the
      // tick skips first-sight computation. Without this, the tick falls
      // through to oneShotJitteredNextCronRunMs which pulls fires up to 90s
      // early on :00/:30 minute marks -- a 60s armLoop landing on a :00 target
      // could fire immediately. The pre-population also covers the secondary
      // case where the cron expression's parse is correct but the early-pull
      // formula is wrong for delay-based scheduling.
      // Hordecode-own: both are set before the job is visible to a tick; MiMo 0.1.12 sets them after the save, and a
      // tick in between fired the new loop at once near :00 and :30.
      if (rt) rt.nextFireAt.set(id, target.getTime())

      LoopState.setLoopState({
        createdBySessionId: creator,
        prompt: input.prompt,
        startedAt: existing?.startedAt ?? now,
        lastScheduledFor: target.getTime(),
        keepaliveStrikes: existing?.keepaliveStrikes ?? 0,
        ...(input.shell ? { shell: input.shell } : {}),
        clampedDelaySeconds: clamped,
      })
      addSessionCronTask({
        id,
        cron,
        prompt: input.prompt,
        ...(input.name ? { name: input.name } : (prior[0]?.name ? { name: prior[0].name } : {})),
        createdAt: now,
        kind: "loop",
        intervalSeconds: clamped,
        recurring: false,
        createdBySessionId: creator,
        ...(input.shell ? { shell: input.shell } : {}),
      })
      yield* persistSessionStore(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))

      yield* LoopState.persistLoopState(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))

      if (rt?.opts.onArmLoop) rt.opts.onArmLoop(input.prompt)

      return {
        id,
        scheduledFor: target.getTime(),
        clampedDelaySeconds: clamped,
        wasClamped,
        supersededCount: prior.length,
      }
    })

  const endLoop: Interface["endLoop"] = (prompt, reason) =>
    Effect.gen(function* () {
      const prior = getSessionCronTasks().filter(
        (t) => t.kind === "loop" && t.prompt === prompt && t.createdBySessionId === rt?.opts.sessionID,
      )
      if (prior.length > 0) {
        removeSessionCronTasks(prior.map((p) => p.id))
        yield* persistSessionStore(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
        if (rt) for (const p of prior) rt.nextFireAt.delete(p.id)
      }
      LoopState.deleteLoopState(rt?.opts.sessionID, prompt)
      yield* LoopState.persistLoopState(rt?.opts.dir).pipe(Effect.orElseSucceed(() => undefined))
      if (rt) {
        rt.opts.onLoopEnded({ reason, prompt })
      }
    })

  const nextFireTime: Interface["nextFireTime"] = () =>
    Effect.sync(() => {
      if (!rt) return null
      const values = [...rt.nextFireAt.values()].filter((v) => Number.isFinite(v))
      if (values.length === 0) return null
      return Math.min(...values)
    })

  const activeSessionID: Interface["activeSessionID"] = () =>
    Effect.sync(() => (!rt || rt.isBoot ? null : rt.opts.sessionID))

  const tickOnce: Interface["tickOnce"] = () => tick()

  return {
    start,
    stop,
    add,
    remove,
    rename,
    setName,
    list,
    get,
    armLoop,
    endLoop,
    nextFireTime,
    activeSessionID,
    tickOnce,
  }
}

// `Scheduler` is a process-wide singleton: it owns a `setInterval` and
// module-level `rt` state, both of which must outlive any single Effect scope.
// Earlier this was `Layer.sync(Scheduler, () => makeImpl())`, which built a
// fresh instance per `yield* Scheduler.Scheduler` and per test scope, leaving
// orphan intervals whose placeholder `rt` (isBoot=true) logged "boot runtime
// not yet replaced" forever and resolved as "All fibers interrupted" between
// tests. The singleton is built lazily on first use and reused thereafter,
// matching the production AppLayer expectation (AppLayer is process-wide and
// holds the only instance).
let singletonInstance: Interface | undefined
export const layer = Layer.sync(Scheduler, () => {
  if (!singletonInstance) singletonInstance = makeImpl()
  return Scheduler.of(singletonInstance)
})

export const defaultLayer = layer

export const node = LayerNode.make({
  service: Scheduler,
  layer,
  deps: [],
})
