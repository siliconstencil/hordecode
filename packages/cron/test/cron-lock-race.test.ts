import { expect, setSystemTime, test } from "bun:test"
import { Effect } from "effect"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { getLockFilePath, tryAcquireSchedulerLock } from "../src/cron-lock"

const DEAD = JSON.stringify({ pid: 2_000_000_000, startedAt: 1 })
const setup = () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? ".", "cron-race-"))
  const lock = getLockFilePath(dir)
  mkdirSync(dirname(lock), { recursive: true })
  return { dir, lock }
}
const leftovers = (lock: string) => readdirSync(dirname(lock)).filter((name) => join(dirname(lock), name).startsWith(`${lock}.`))

test("a dead lock is replaced and no temp file or guard is left", async () => {
  const { dir, lock } = setup()
  writeFileSync(lock, DEAD)
  expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
  expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid)
  expect(leftovers(lock)).toEqual([])
})

test("another process replacing the dead lock wins; a guard left by a crash expires", async () => {
  const { dir, lock } = setup()
  writeFileSync(lock, DEAD)
  mkdirSync(`${lock}.takeover`)
  expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(false)
  expect(readFileSync(lock, "utf8")).toBe(DEAD)
  const old = Date.now() / 1000 - 120
  utimesSync(`${lock}.takeover`, old, old)
  expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
  expect(existsSync(`${lock}.takeover`)).toBe(false)
})

// Real processes: each holds the lock until every other one has answered.
for (const stale of [false, true])
  test(`eight processes, one owner (dead lock present: ${stale})`, async () => {
    const { dir, lock } = setup()
    if (stale) writeFileSync(lock, DEAD)
    const code = `
      const { Effect } = await import("effect")
      const { tryAcquireSchedulerLock } = await import(${JSON.stringify(join(import.meta.dir, "../src/cron-lock.ts"))})
      process.stdout.write("ready\\n")
      for await (const _ of process.stdin) break
      process.stdout.write(String(await Effect.runPromise(tryAcquireSchedulerLock({ dir: ${JSON.stringify(dir)} }))) + "\\n")
      await new Promise(() => setInterval(() => {}, 1000))
    `
    const workers = Array.from({ length: 8 }, () => {
      const child = Bun.spawn([process.execPath, "-e", code], {
        cwd: join(import.meta.dir, ".."),
        env: process.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      })
      const reader = child.stdout.getReader()
      let text = ""
      const line = async () => {
        while (!text.includes("\n")) {
          const chunk = await reader.read()
          if (chunk.done) throw new Error("worker ended early")
          text += new TextDecoder().decode(chunk.value)
        }
        const at = text.indexOf("\n")
        const result = text.slice(0, at)
        text = text.slice(at + 1)
        return result
      }
      return { child, line }
    })
    try {
      expect(await Promise.all(workers.map((w) => w.line()))).toEqual(Array(8).fill("ready"))
      for (const w of workers) {
        w.child.stdin.write("go\n")
        w.child.stdin.flush()
      }
      const answers = await Promise.all(workers.map((w) => w.line()))
      expect(answers.filter((a) => a === "true")).toHaveLength(1)
    } finally {
      for (const w of workers) w.child.kill()
      await Promise.all(workers.map((w) => w.child.exited))
    }
  }, 30_000)

test.if(process.platform === "linux")("a wall clock step does not make a living owner look dead", async () => {
  const { dir } = setup()
  const code = `
    const { Effect } = await import("effect")
    const { tryAcquireSchedulerLock } = await import(${JSON.stringify(join(import.meta.dir, "../src/cron-lock.ts"))})
    process.stdout.write(String(await Effect.runPromise(tryAcquireSchedulerLock({ dir: ${JSON.stringify(dir)} }))) + "\\n")
    await new Promise(() => setInterval(() => {}, 1000))
  `
  const owner = Bun.spawn([process.execPath, "-e", code], {
    cwd: join(import.meta.dir, ".."),
    env: process.env,
    stdout: "pipe",
    stderr: "inherit",
  })
  try {
    expect(new TextDecoder().decode((await owner.stdout.getReader().read()).value)).toBe("true\n")
    for (const step of [-3_600_000, 5_000, 3_600_000]) {
      setSystemTime(Date.now() + step)
      expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(false)
      setSystemTime()
    }
  } finally {
    setSystemTime()
    owner.kill("SIGKILL")
  }
  await owner.exited
  expect(await Effect.runPromise(tryAcquireSchedulerLock({ dir }))).toBe(true)
})
