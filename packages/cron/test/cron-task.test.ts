import { Schema } from "effect"
import { describe, it, expect } from "bun:test"
import { CronTask, findMissedTasks } from "../src/cron-task"

describe("CronTask schema", () => {
  it("validates a well-formed task", () => {
    const task = {
      id: "test-1",
      cron: "*/5 * * * *",
      prompt: "hello",
      createdAt: Date.now(),
    }
    expect(Schema.is(CronTask)(task)).toBe(true)
  })

  it("rejects a task without required fields", () => {
    expect(Schema.is(CronTask)({})).toBe(false)
    expect(Schema.is(CronTask)({ id: "x" })).toBe(false)
  })

  it("accepts an optional name field", () => {
    const task = {
      id: "test-1",
      cron: "*/5 * * * *",
      prompt: "hello",
      name: "Daily digest",
      createdAt: Date.now(),
    }
    expect(Schema.is(CronTask)(task)).toBe(true)
  })

  it("accepts an optional timezone field", () => {
    const task = {
      id: "test-1",
      cron: "30 9 * * *",
      prompt: "hello",
      timezone: "Europe/Istanbul",
      createdAt: Date.now(),
    }
    expect(Schema.is(CronTask)(task)).toBe(true)
  })
})

describe("findMissedTasks", () => {
  it("returns empty array for no tasks", () => {
    expect(findMissedTasks([], Date.now())).toEqual([])
  })

  it("does not flag recurring tasks as missed", () => {
    const task = {
      id: "t1",
      cron: "* * * * *",
      prompt: "test",
      createdAt: Date.now() - 300_000, // 5 min ago
      recurring: true,
    }
    expect(findMissedTasks([task], Date.now())).toEqual([])
  })

  it("flags missed one-shot tasks", () => {
    const yesterday = Date.now() - 86_400_000
    const task = { id: "t1", cron: "0 9 * * *", prompt: "test", createdAt: yesterday, recurring: false }
    const missed = findMissedTasks([task], Date.now())
    expect(missed.length).toBe(1)
    expect(missed[0].id).toBe("t1")
  })
})

describe("durable task file safety", () => {
  it("keeps a copy of a damaged file and writes atomically", async () => {
    const { Effect } = await import("effect")
    const fs = await import("fs/promises")
    const path = await import("path")
    const { readCronTasks, writeCronTasks, getCronFilePath } = await import("../src/cron-task")
    const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? ".", "cron-g2-"))
    const file = getCronFilePath(dir)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '{"tasks": [{"id": "a"')
    // The scheduler reads every second: repeated reads of one damaged state leave one copy.
    for (let i = 0; i < 5; i++) {
      expect(await Effect.runPromise(readCronTasks(dir))).toEqual([])
      await Bun.sleep(2)
    }
    const kept = (await fs.readdir(path.dirname(file))).filter((f) => f.includes(".damaged-"))
    expect(kept.length).toBe(1)
    await Effect.runPromise(writeCronTasks([], dir))
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ tasks: [] })
    expect((await fs.readdir(path.dirname(file))).some((f) => f.includes(".tmp-"))).toBe(false)
    await fs.rm(dir, { recursive: true, force: true })
  })
})
