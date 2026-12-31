import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdtempSync, writeFileSync, utimesSync, existsSync } from "node:fs"
import { join } from "node:path"
import { LEGACY_LOCK_MAX_AGE_MS, sweepStaleLockFiles } from "../src/cron-lock"

// Lock files of crashed processes were never removed.
describe("sweepStaleLockFiles", () => {
  test("removes old locks of dead owners and keeps recent ones", async () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? ".", "cron-sweep-"))
    const dead = JSON.stringify({ pid: 2_000_000_000, startedAt: 1 })
    const old = (Date.now() - LEGACY_LOCK_MAX_AGE_MS - 86_400_000) / 1000
    const write = (name: string, body: string, mtime?: number) => {
      writeFileSync(join(dir, name), body)
      if (mtime) utimesSync(join(dir, name), mtime, mtime)
    }
    write("old-dead.lock", dead, old)
    write("recent-dead.lock", dead)
    write("old-garbage.lock", "{not json", old)
    write("other.txt", dead, old)
    const removed = await Effect.runPromise(sweepStaleLockFiles(dir))
    expect(removed).toBe(2)
    expect(existsSync(join(dir, "old-dead.lock"))).toBe(false)
    expect(existsSync(join(dir, "old-garbage.lock"))).toBe(false)
    expect(existsSync(join(dir, "recent-dead.lock"))).toBe(true)
    expect(existsSync(join(dir, "other.txt"))).toBe(true)
  })
})
