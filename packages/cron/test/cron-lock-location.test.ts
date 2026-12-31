import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { existsSync, mkdtempSync, readdirSync, statSync } from "fs"
import { mkdir, utimes, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { Global } from "@opencode-ai/core/global"
import {
  getLockFilePath,
  getUnfoldedLockFilePath,
  refreshSchedulerLock,
  releaseSchedulerLock,
  tryAcquireSchedulerLock,
} from "../src/cron-lock"

const mk = () => mkdtempSync(join(tmpdir(), "cron-lockloc-"))
const wallNow = () => new Date().getTime()

describe("scheduler lock location", () => {
  it("keeps the lock out of the project tree (no untracked file in the user's repo)", async () => {
    const dir = mk()
    expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
    expect(existsSync(join(dir, ".hordecode", ".cron-lock"))).toBe(false)
    expect(readdirSync(dir)).toEqual([])
    const lock = getLockFilePath(dir)
    expect(lock.startsWith(Global.Path.state)).toBe(true)
    expect(existsSync(lock)).toBe(true)
    await Effect.runPromise(releaseSchedulerLock({ dir }))
    expect(existsSync(lock)).toBe(false)
  })

  it("keys the lock by project: same dir maps to one path, different dirs to different paths", () => {
    const a = mk()
    const b = mk()
    expect(getLockFilePath(a)).toBe(getLockFilePath(a))
    expect(getLockFilePath(a)).not.toBe(getLockFilePath(b))
  })
})

describe("upgrade overlap with the legacy in-project lock", () => {
  const legacy = (dir: string) => join(dir, ".hordecode", ".cron-lock")
  const writeLegacy = async (dir: string, info: unknown) => {
    await mkdir(join(dir, ".hordecode"), { recursive: true })
    await writeFile(legacy(dir), typeof info === "string" ? info : JSON.stringify(info))
  }

  it("does not acquire while a live old-version scheduler holds the legacy lock", async () => {
    const dir = mk()
    const child = Bun.spawn(["sleep", "30"])
    try {
      await writeLegacy(dir, { pid: child.pid, startedAt: wallNow() })
      expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(false)
      expect(existsSync(getLockFilePath(dir))).toBe(false)
    } finally {
      child.kill()
      await child.exited
    }
  })

  it("acquires when the legacy lock's owner is dead, malformed, or this process", async () => {
    for (const info of [{ pid: 2 ** 22 + 12345, startedAt: 1 }, "not json", "{}"]) {
      const dir = mk()
      await writeLegacy(dir, info)
      expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
      await Effect.runPromise(releaseSchedulerLock({ dir }))
    }
  })

  it("leaves the legacy file in place (nothing is deleted) and never creates one", async () => {
    const dir = mk()
    await writeLegacy(dir, { pid: 2 ** 22 + 54321, startedAt: 1 })
    expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
    expect(existsSync(legacy(dir))).toBe(true)
    await Effect.runPromise(releaseSchedulerLock({ dir }))
    const clean = mk()
    await Effect.runPromise(tryAcquireSchedulerLock({ dir: clean }))
    expect(existsSync(legacy(clean))).toBe(false)
    await Effect.runPromise(releaseSchedulerLock({ dir: clean }))
  })

  // Hosts without /proc (macOS, BSD): the PID-recycle check cannot run, so a live pid alone proves nothing.
  describe("on a host where the pid start time cannot be verified", () => {
    const DAY = 86_400_000
    const acquire = (dir: string) => Effect.runPromise(tryAcquireSchedulerLock({ dir, platform: "darwin" }))

    it("a young legacy lock with a live pid still blocks", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeLegacy(dir, { pid: child.pid, startedAt: wallNow() - 3_600_000 })
        expect(await acquire(dir)).toBe(false)
      } finally {
        child.kill()
        await child.exited
      }
    })

    it("an old legacy lock with a live (probably recycled) pid is stale: max age", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeLegacy(dir, { pid: child.pid, startedAt: wallNow() - 8 * DAY })
        expect(await acquire(dir)).toBe(true)
        await Effect.runPromise(releaseSchedulerLock({ dir, platform: "darwin" }))
      } finally {
        child.kill()
        await child.exited
      }
    })

    it("a dead pid is stale by kill(pid, 0) whatever the age", async () => {
      const dir = mk()
      await writeLegacy(dir, { pid: 2 ** 22 + 777, startedAt: wallNow() })
      expect(await acquire(dir)).toBe(true)
      await Effect.runPromise(releaseSchedulerLock({ dir, platform: "darwin" }))
    })

    it("on Linux the recycle check still decides, not the age", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeLegacy(dir, { pid: child.pid, startedAt: wallNow() - 8 * DAY })
        // startedAt is a week before the pid's real start time: /proc says the pid was reassigned.
        expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
        await Effect.runPromise(releaseSchedulerLock({ dir }))
      } finally {
        child.kill()
        await child.exited
      }
    })
  })

  describe("current-format lock on a host without /proc", () => {
    const DAY = 86_400_000
    const acquire = (dir: string) => Effect.runPromise(tryAcquireSchedulerLock({ dir, platform: "darwin" }))
    const writeCurrent = async (dir: string, info: unknown, ageMs: number) => {
      const file = getLockFilePath(dir, "darwin")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(info))
      const at = new Date(Date.now() - ageMs)
      await utimes(file, at, at)
    }

    it("a young lock with a live pid blocks", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeCurrent(dir, { pid: child.pid, startedAt: Date.now() - 3_600_000 }, 3_600_000)
        expect(await acquire(dir)).toBe(false)
      } finally {
        child.kill()
        await child.exited
      }
    })

    it("an old lock with a live pid and no recent heartbeat expires", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeCurrent(dir, { pid: child.pid, startedAt: Date.now() - 8 * DAY }, 8 * DAY)
        expect(await acquire(dir)).toBe(true)
        await Effect.runPromise(releaseSchedulerLock({ dir, platform: "darwin" }))
      } finally {
        child.kill()
        await child.exited
      }
    })

    it("an old lock whose owner keeps a heartbeat still blocks", async () => {
      const dir = mk()
      const child = Bun.spawn(["sleep", "30"])
      try {
        await writeCurrent(dir, { pid: child.pid, startedAt: Date.now() - 8 * DAY }, 60_000)
        expect(await acquire(dir)).toBe(false)
      } finally {
        child.kill()
        await child.exited
      }
    })

    it("the owner refreshes its heartbeat and learns when it lost the lock", async () => {
      const dir = mk()
      expect(await acquire(dir)).toBe(true)
      const file = getLockFilePath(dir, "darwin")
      const old = new Date(Date.now() - DAY)
      await utimes(file, old, old)
      expect(await Effect.runPromise(refreshSchedulerLock({ dir, platform: "darwin" }))).toBe(true)
      expect(Date.now() - statSync(file).mtimeMs).toBeLessThan(60_000)
      await writeFile(file, JSON.stringify({ pid: 2 ** 22 + 99, startedAt: 1 }))
      expect(await Effect.runPromise(refreshSchedulerLock({ dir, platform: "darwin" }))).toBe(false)
    })

    it("folds case in the lock key on Windows and macOS only", () => {
      const a = join(mk(), "Proj")
      const b = a.slice(0, -4) + "PROJ"
      expect(getLockFilePath(a, "darwin")).toBe(getLockFilePath(b, "darwin"))
      expect(getLockFilePath(a, "win32")).toBe(getLockFilePath(b, "win32"))
      expect(getLockFilePath(a, "linux")).not.toBe(getLockFilePath(b, "linux"))
    })

    it("a live previous-version lock under the unfolded key blocks", async () => {
      const dir = join(mk(), "MixedCase")
      await mkdir(dir)
      const child = Bun.spawn(["sleep", "30"])
      try {
        const old = getUnfoldedLockFilePath(dir)
        await mkdir(dirname(old), { recursive: true })
        await writeFile(old, JSON.stringify({ pid: child.pid, startedAt: Date.now() }))
        expect(await acquire(dir)).toBe(false)
      } finally {
        child.kill()
        await child.exited
      }
    })
  })
})
