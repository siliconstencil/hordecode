import { Effect } from "effect"
import { join } from "path"
import { link, mkdir, readFile, rename, rmdir, stat, unlink, utimes, writeFile, open } from "fs/promises"
import { readFileSync, realpathSync } from "fs"
import { createHash, randomUUID } from "crypto"
import { Log } from "@opencode-ai/core/util"
import { Global } from "@opencode-ai/core/global"

const log = Log.create({ service: "cron-lock" })

export type LockInfo = {
  /** Linux: start time in clock ticks since boot, /proc/<pid>/stat field 22. Absent in locks of 0.1.7 and older. */
  startTicks?: number
  pid: number
  startedAt: number
  identity?: string
}

const wallNow = () => new Date().getTime()

// The lock lives in the global state dir, keyed by the project's real path, so it never appears in the
// user's working tree (an in-project .hordecode/.cron-lock showed up as an untracked file in git status).
// Same project -> same path in every process, so cross-process single-fire semantics are unchanged.
// On Windows and macOS one directory has many spellings (case), so the key folds case there.
const lockKeyPath = (dir: string | undefined, fold: boolean) => {
  const abs = join(dir ?? process.cwd())
  let real = abs
  try {
    real = realpathSync.native(abs)
  } catch {}
  const key = createHash("sha256")
    .update(fold ? real.toLowerCase() : real)
    .digest("hex")
    .slice(0, 32)
  return join(Global.Path.state, "cron-locks", `${key}.lock`)
}

export const getLockFilePath = (dir?: string, platform: NodeJS.Platform = process.platform) =>
  lockKeyPath(dir, platform === "win32" || platform === "darwin")

// The key before case folding. A scheduler of the previous version on Windows or macOS holds this path.
export const getUnfoldedLockFilePath = (dir?: string) => lockKeyPath(dir, false)

// Locations before the lock moved out of the project tree. A scheduler of the previous version still holds
// <project>/.hordecode/.cron-lock; during an upgrade both versions can run on one project, so the new
// version checks it before acquiring (it never creates, rewrites or deletes that file).
export const getLegacyLockFilePath = (dir?: string) => join(dir ?? process.cwd(), ".hordecode", ".cron-lock")

const parseLockInfo = (raw: string): LockInfo | null => {
  const obj = Effect.runSync(
    Effect.try({ try: () => JSON.parse(raw) as Record<string, unknown>, catch: () => null }).pipe(
      Effect.orElseSucceed(() => null),
    ),
  )
  if (obj === null) return null
  if (typeof obj.pid !== "number") return null
  if (typeof obj.startedAt !== "number") return null
  const out: LockInfo = { pid: obj.pid, startedAt: obj.startedAt }
  if (typeof obj.identity === "string") out.identity = obj.identity
  if (typeof obj.startTicks === "number") out.startTicks = obj.startTicks
  return out
}

// Read a Linux pid's start time (jiffies since boot, field 22 of /proc/<pid>/stat).
// Returns null on non-Linux, on read failure, or on parse failure. The caller
// uses this to detect PID recycling: if /proc reports a start time AFTER what's
// stored in the lock, the original owner died and the PID was reassigned.
const readPidStartJiffies = (pid: number, platform: NodeJS.Platform = process.platform): number | null => {
  if (platform !== "linux") return null
  return Effect.runSync(
    Effect.try({
      try: () => {
        const raw = readFileSync(`/proc/${pid}/stat`, "utf-8")
        // The comm field (field 2) is parenthesised and may contain spaces; skip past the last `)`.
        const lastParen = raw.lastIndexOf(")")
        if (lastParen < 0) return null as number | null
        const rest = raw.slice(lastParen + 2).split(/\s+/)
        // After the comm field, indexing is 0=state(3), so starttime(22) is at rest[19].
        const jiffies = parseInt(rest[19] ?? "", 10)
        return Number.isFinite(jiffies) ? jiffies : null
      },
      catch: () => null as number | null,
    }).pipe(Effect.orElseSucceed(() => null as number | null)),
  )
}

// Read /proc/uptime and return current system uptime in ms.
// /proc/uptime format: "<seconds-since-boot> <idle-seconds>", both floats.
const readUptimeMs = (platform: NodeJS.Platform = process.platform): number | null => {
  if (platform !== "linux") return null
  return Effect.runSync(
    Effect.try({
      try: () => {
        const raw = readFileSync("/proc/uptime", "utf-8")
        const first = raw.split(/\s+/)[0]
        const sec = parseFloat(first ?? "")
        return Number.isFinite(sec) ? Math.floor(sec * 1000) : null
      },
      catch: () => null as number | null,
    }).pipe(Effect.orElseSucceed(() => null as number | null)),
  )
}

let selfStartJiffies: number | null | undefined = undefined
const getSelfStartJiffies = (): number | null => {
  if (selfStartJiffies === undefined) selfStartJiffies = readPidStartJiffies(process.pid)
  return selfStartJiffies
}

// Cached at first successful read: milliseconds-per-jiffy. On typical Linux
// systems CLK_TCK=100 so this is ~10, but we don't hardcode -- we derive it
// from the correspondence between our own PROC_STARTED_AT (epoch ms) and our
// own /proc starttime (boot-relative jiffies), using /proc/uptime to pin the
// boot moment. Node doesn't expose sysconf(_SC_CLK_TCK) portably.
let cachedMsPerJiffy: number | null | undefined = undefined
let cachedProcStartedAt: number | undefined = undefined

const readClkTck = (): number | null => {
  if (process.platform !== "linux") return null
  const raw = readFileSync("/proc/self/auxv")
  const word = process.arch === "ia32" || process.arch === "arm" ? 4 : 8
  for (let offset = 0; offset + word * 2 <= raw.length; offset += word * 2) {
    const type = word === 4 ? raw.readUInt32LE(offset) : Number(raw.readBigUInt64LE(offset))
    if (type === 0) return null
    if (type === 17) {
      const value = word === 4 ? raw.readUInt32LE(offset + word) : Number(raw.readBigUInt64LE(offset + word))
      return value > 0 ? value : null
    }
  }
  return null
}

const getMsPerJiffy = (): number | null => {
  if (cachedMsPerJiffy !== undefined) return cachedMsPerJiffy
  const clkTck = readClkTck()
  cachedMsPerJiffy = clkTck === null ? null : 1000 / clkTck
  return cachedMsPerJiffy
}

const getProcStartedAt = (): number => {
  if (cachedProcStartedAt !== undefined) return cachedProcStartedAt
  const selfJiffies = getSelfStartJiffies()
  const msPerJiffy = getMsPerJiffy()
  const uptimeMs = readUptimeMs()
  cachedProcStartedAt =
    selfJiffies !== null && msPerJiffy !== null && uptimeMs !== null
      ? wallNow() - uptimeMs + selfJiffies * msPerJiffy
      : wallNow()
  return cachedProcStartedAt
}

// True if the pid in the lock genuinely names the live process that wrote it.
// PR #1479 finding #7: process.kill(pid, 0) alone says "some process with this
// PID is alive" -- a recycled PID would falsely report the lock as held. On
// Linux, cross-check the pid's start time against the lock's startedAt to
// detect recycling; the previous version of this code did the arithmetic
// wrong (dividing self-uptime by boot-relative jiffies, which are unrelated
// quantities) and never actually triggered.
// True if the pid in the lock genuinely names the live process that wrote it.
// PR #1479 finding #7: process.kill(pid, 0) alone says "some process with this
// PID is alive" -- a recycled PID would falsely report the lock as held. On
// Linux, cross-check the pid's start time against the lock's startedAt to
// detect recycling.
//
// PR #1479 re-review round 2: this used to be wrapped in Effect.try({try, catch})
// piped to orElseSucceed(() => false). That was subtly wrong: Effect.try's
// `catch` handler's return value populates the ERROR channel, not the success
// channel, so `catch: () => true` (intended for EPERM = "alive, just can't
// signal it") produced a failed effect carrying `true` as its error -- which
// orElseSucceed then replaced with `false`. Net: EPERM -> judged dead -> any
// scheduler running under a different uid than the current lock owner would
// take over and become a second concurrent owner. Plain sync JS with a real
// try/catch matches the intent.
type PidState = "dead" | "verified" | "unverified"

// "dead": the pid does not exist. "verified": it exists and (Linux) its start time matches the lock.
// "unverified": it exists but the recycle check cannot run (non-Linux, /proc unreadable), so the pid may
// belong to an unrelated process that reused the number.
const pidState = (owner: LockInfo, platform: NodeJS.Platform = process.platform): PidState => {
  const { pid, startedAt } = owner
  try {
    process.kill(pid, 0)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    // EPERM = pid exists but we can't signal it (different uid). Treat as
    // alive so we don't take over a foreign-user's lock and double-fire.
    // ESRCH (or anything else) = truly dead -> treat as dead.
    return code === "EPERM" ? "unverified" : "dead"
  }
  // Liveness probe says yes. Check for PID recycling on Linux.
  const otherJiffies = readPidStartJiffies(pid, platform)
  // The kernel's own start tick does not move with the wall clock. The epoch comparison below does: a clock step of
  // more than 2 s made a living owner look dead, and a second scheduler took its lock.
  if (otherJiffies !== null && owner.startTicks !== undefined)
    return otherJiffies === owner.startTicks ? "verified" : "dead"
  const msPerJiffy = getMsPerJiffy()
  const uptimeMs = readUptimeMs(platform)
  if (otherJiffies === null || msPerJiffy === null || uptimeMs === null) return "unverified"

  // Reconstruct when THIS pid actually started, in epoch ms.
  const bootTimeMs = wallNow() - uptimeMs
  const otherStartedAtMs = bootTimeMs + otherJiffies * msPerJiffy

  // The live pid is the ORIGINAL lock owner only if its actual start time
  // matches the claimed startedAt (within slop). Any material discrepancy --
  // pid younger than claim OR older than claim -- means the pid has been
  // reassigned since the lock was written. 2s slop for clock/jiffy rounding.
  return Math.abs(otherStartedAtMs - startedAt) <= 2_000 ? "verified" : "dead"
}

// The lock owner touches the file while it runs (refreshSchedulerLock), so the file time is its heartbeat.
const lockMtime = (path: string) =>
  Effect.tryPromise({ try: async () => (await stat(path)).mtimeMs, catch: () => 0 }).pipe(Effect.orElseSucceed(() => 0))

// A lock held by a live pid that cannot be verified (no /proc) is trusted until neither its start time nor
// its last heartbeat is newer than LEGACY_LOCK_MAX_AGE_MS; then the pid is taken as reused.
const heldBy = (info: LockInfo, path: string, platform?: NodeJS.Platform) =>
  Effect.gen(function* () {
    const state = pidState(info, platform)
    if (state !== "unverified") return state !== "dead"
    const seen = Math.max(info.startedAt, yield* lockMtime(path))
    return Date.now() - seen <= LEGACY_LOCK_MAX_AGE_MS
  })

/** How often the owner refreshes its heartbeat; far below LEGACY_LOCK_MAX_AGE_MS. */
export const LOCK_HEARTBEAT_MS = 3_600_000

// A legacy (in-project) lock whose owner cannot be verified is trusted for this long, then ignored: the old
// version never refreshed the file, so on hosts without /proc a recycled pid would block cron forever.
export const LEGACY_LOCK_MAX_AGE_MS = 7 * 86_400_000

// The lock appears with its content in one step (hard link of a finished temp file). Creating it empty and
// writing afterwards let a second process read the empty file, call it malformed and take it over (measured:
// 3 double owners in 200 races). A file system without hard links falls back to that older way.
// Returns "created" on success, "exists" if file already present, "error" otherwise.
const writeLockExclusive = (path: string, info: LockInfo) =>
  Effect.tryPromise({
    try: async () => {
      const tmp = `${path}.tmp.${process.pid}.${randomUUID()}`
      try {
        await writeFile(tmp, JSON.stringify(info))
        const code = await link(tmp, path).then(
          () => undefined,
          (e: NodeJS.ErrnoException) => e.code ?? "unknown",
        )
        if (code === undefined) return "created" as const
        if (code === "EEXIST") return "exists" as const
      } finally {
        await unlink(tmp).catch(() => undefined)
      }
      const fh = await open(path, "wx").catch((e: NodeJS.ErrnoException) => {
        if (e.code === "EEXIST") return null
        throw e
      })
      if (fh === null) return "exists" as const
      await fh.writeFile(JSON.stringify(info))
      await fh.close()
      return "created" as const
    },
    catch: () => "error" as const,
  }).pipe(Effect.orElseSucceed(() => "error" as const))

const TAKEOVER_STALE_MS = 60_000

// Replacing or removing a dead lock happens under a guard directory (mkdir is atomic; same pattern as the
// breaker in core util/effect-flock.ts) and only while the file still holds what was judged dead. Without it two
// processes that read the same dead lock both replaced it and both believed they owned it (6 in 200 races).
// A guard left by a crash is dropped after a minute.
const replaceDeadLock = (path: string, judged: string, act: () => Promise<void>) =>
  Effect.tryPromise({
    try: async () => {
      const guard = `${path}.takeover`
      const claim = () =>
        mkdir(guard).then(
          () => true,
          () => false,
        )
      if (!(await claim())) {
        const seen = await stat(guard).catch(() => undefined)
        if (!seen || Date.now() - seen.mtimeMs <= TAKEOVER_STALE_MS) return false
        await rmdir(guard).catch(() => undefined)
        if (!(await claim())) return false
      }
      try {
        if ((await readFile(path, "utf-8").catch(() => null)) !== judged) return false
        await act()
        return true
      } finally {
        await rmdir(guard).catch(() => undefined)
      }
    },
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false))

const overwriteLock = (path: string, info: LockInfo, judged: string) =>
  replaceDeadLock(path, judged, async () => {
    const tmp = `${path}.tmp.${process.pid}.${randomUUID()}`
    try {
      await writeFile(tmp, JSON.stringify(info))
      await rename(tmp, path)
    } catch (error) {
      await unlink(tmp).catch(() => undefined)
      throw error
    }
  })

const readLockFile = (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, "utf-8"),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null as string | null))

// A lock is removed only on a clean release, so every crashed or
// killed process left one file per project dir (583 measured, 186 older than 7 d). Once per process, remove
// lock files untouched for LEGACY_LOCK_MAX_AGE_MS whose owner pid is dead; a live owner refreshes the file hourly.
let staleLocksSwept = false
export const sweepStaleLockFiles = (dir: string, platform?: NodeJS.Platform) =>
  Effect.tryPromise({
    try: async () => {
      const { readdir } = await import("fs/promises")
      let removed = 0
      for (const name of await readdir(dir)) {
        if (!name.endsWith(".lock")) continue
        const file = join(dir, name)
        const info = await stat(file).catch(() => undefined)
        if (!info || Date.now() - info.mtimeMs <= LEGACY_LOCK_MAX_AGE_MS) continue
        const raw = await readFile(file, "utf8").catch(() => null)
        if (raw === null) continue
        const parsed = parseLockInfo(raw)
        if (parsed && pidState(parsed, platform) !== "dead") continue
        if (await Effect.runPromise(replaceDeadLock(file, raw, () => unlink(file)))) removed++
      }
      return removed
    },
    catch: () => 0,
  }).pipe(
    Effect.orElseSucceed(() => 0),
    Effect.tap((removed) => Effect.sync(() => removed > 0 && log.info("stale cron locks removed", { removed }))),
  )

// The scheduler asks again every OWNER_RETRY_MS; name each blocking owner once, not on every try.
const namedOwners = new Set<number>()
const firstTime = (pid: number) => !namedOwners.has(pid) && !!namedOwners.add(pid)

export const tryAcquireSchedulerLock = (opts?: { dir?: string; lockIdentity?: string; platform?: NodeJS.Platform }) =>
  Effect.gen(function* () {
    const path = getLockFilePath(opts?.dir, opts?.platform)
    yield* Effect.tryPromise({
      try: () => mkdir(join(path, ".."), { recursive: true }),
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => undefined))
    if (!staleLocksSwept) {
      staleLocksSwept = true
      yield* sweepStaleLockFiles(join(path, ".."), opts?.platform)
    }

    const legacyRaw = yield* readLockFile(getLegacyLockFilePath(opts?.dir))
    const legacy = legacyRaw === null ? null : parseLockInfo(legacyRaw)
    if (legacy !== null && legacy.pid !== process.pid) {
      const state = pidState(legacy, opts?.platform)
      const stale = state === "dead" || (state === "unverified" && wallNow() - legacy.startedAt > LEGACY_LOCK_MAX_AGE_MS)
      if (!stale) {
        if (firstTime(legacy.pid)) log.warn("legacy in-project cron lock held by a live process; the cron scheduler is not started here", {
          pid: legacy.pid,
          verified: state === "verified",
          file: getLegacyLockFilePath(opts?.dir),
        })
        return false
      }
      if (state === "unverified") {
        log.warn("ignoring an old legacy cron lock whose pid cannot be verified", { pid: legacy.pid, startedAt: legacy.startedAt })
      }
    }

    const self: LockInfo = {
      pid: process.pid,
      startedAt: getProcStartedAt(),
      ...(getSelfStartJiffies() !== null ? { startTicks: getSelfStartJiffies()! } : {}),
      ...(opts?.lockIdentity ? { identity: opts.lockIdentity } : {}),
    }

    // A previous-version scheduler keyed by the unfolded spelling still owns this project while it lives.
    const unfolded = getUnfoldedLockFilePath(opts?.dir)
    if (unfolded !== path) {
      const raw = yield* readLockFile(unfolded)
      const info = raw === null ? null : parseLockInfo(raw)
      if (info !== null && info.pid !== process.pid && (yield* heldBy(info, unfolded, opts?.platform))) {
        if (firstTime(info.pid)) log.warn("cron lock held under the previous key by a live process; the cron scheduler is not started here", {
          pid: info.pid,
        })
        return false
      }
    }

    const createResult = yield* writeLockExclusive(path, self)
    if (createResult === "created") {
      log.debug("acquired (fresh)", { pid: self.pid })
      return true
    }
    if (createResult === "error") {
      log.debug("acquire failed (unexpected fs error)")
      return false
    }

    const raw = yield* readLockFile(path)
    // The owner released it between the two steps: one more exclusive try.
    if (raw === null) return (yield* writeLockExclusive(path, self)) === "created"

    const existing = parseLockInfo(raw)
    if (existing === null) {
      log.debug("malformed lock; taking over")
      const ow = yield* overwriteLock(path, self, raw)
      return ow
    }

    if (existing.pid === process.pid && existing.startedAt === getProcStartedAt()) {
      log.debug("already owned by self (idempotent)")
      return true
    }

    if (!(yield* heldBy(existing, path, opts?.platform))) {
      log.debug("previous owner dead or recycled; taking over", { deadPid: existing.pid })
      const ow = yield* overwriteLock(path, self, raw)
      return ow
    }

    log.debug("lock held by live process", { pid: existing.pid })
    return false
  })

// The owner's heartbeat. False when the lock no longer names this process (another scheduler took it over),
// so the caller stops acting as owner.
export const refreshSchedulerLock = (opts?: { dir?: string; platform?: NodeJS.Platform }) =>
  Effect.gen(function* () {
    const path = getLockFilePath(opts?.dir, opts?.platform)
    const raw = yield* readLockFile(path)
    const info = raw === null ? null : parseLockInfo(raw)
    if (info === null || info.pid !== process.pid || info.startedAt !== getProcStartedAt()) return false
    const now = new Date()
    return yield* Effect.tryPromise({ try: () => utimes(path, now, now), catch: () => undefined }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => true),
    )
  })

export const releaseSchedulerLock = (opts?: { dir?: string; platform?: NodeJS.Platform }) =>
  Effect.gen(function* () {
    const path = getLockFilePath(opts?.dir, opts?.platform)
    const raw = yield* readLockFile(path)
    if (raw === null) return
    const existing = parseLockInfo(raw)
    if (existing === null) return
    if (existing.pid !== process.pid) return
    yield* Effect.tryPromise({
      try: () => unlink(path),
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => undefined))
    log.debug("released", { pid: process.pid })
  })
