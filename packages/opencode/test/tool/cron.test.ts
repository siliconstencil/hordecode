import { describe, it, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Scheduler, failureNoticeDue } from "@opencode-ai/cron/scheduler"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Truncate } from "@/tool/truncate"
import { makeCronTool } from "../../src/tool/cron"
import { MessageID, SessionID } from "../../src/session/schema"

type Row = { id: string; name?: string; cron?: string; prompt?: string; shell?: string; timezone?: string }

function harness(refuse?: string) {
  const rows: Row[] = []
  const asked: string[] = []
  const layer = Layer.mergeAll(
    Layer.succeed(Scheduler, {
      add: (task: Omit<Row, "id">) => {
        const row = { ...task, id: `c${rows.length + 1}` }
        rows.push(row)
        return Effect.succeed(row as never)
      },
      list: () => Effect.succeed(rows as never),
      get: (id: string) => Effect.succeed((rows.find((row) => row.id === id) ?? null) as never),
      remove: (id: string) => {
        const at = rows.findIndex((row) => row.id === id)
        if (at >= 0) rows.splice(at, 1)
        return Effect.succeed(at >= 0)
      },
    } as unknown as Scheduler["Service"]),
    Layer.mock(Config.Service, { get: () => Effect.succeed({} as never) }),
    Layer.mock(Agent.Service, { get: () => Effect.succeed({ name: "build", mode: "primary" } as unknown as Agent.Info) }),
    Layer.mock(Truncate.Service, { output: (text: string) => Effect.succeed({ content: text, truncated: false } as const) }),
  )
  const run = (operation: object) =>
    Effect.gen(function* () {
      const tool = yield* (yield* makeCronTool((command) =>
        Effect.sync(() => {
          asked.push(command)
          return refuse
        }),
      )).init()
      return yield* tool.execute({ operation } as never, {
        sessionID: SessionID.make("ses-cron"),
        messageID: MessageID.ascending(),
        agent: "build",
        abort: new AbortController().signal,
        messages: [],
        metadata: () => Effect.void,
        ask: (input: { patterns: readonly string[] }) => Effect.sync(() => void asked.push(...input.patterns)),
      } as never)
    }).pipe(Effect.provide(layer), Effect.runPromise)
  return { rows, asked, run }
}

describe("cron tool", () => {
  it("keeps no job and no loop when the shell checks refuse the command", async () => {
    const { rows, asked, run } = harness("not allowed")
    const job = await run({ action: "schedule", cron: "0 9 * * *", prompt: "x", shell: "df -h" })
    const loop = await run({ action: "loop", prompt: "x", delay_seconds: 60, reason: "x", shell: "df -h" })
    expect([job.output, loop.output]).toEqual(["not allowed", "not allowed"])
    expect(asked).toEqual(["df -h", "df -h"])
    expect(rows).toEqual([])
  })

  it("stores a schedule with its name, time zone and shell command, and asks for the command", async () => {
    const { rows, asked, run } = harness()
    await run({ action: "schedule", cron: "0 9 * * *", prompt: "digest", name: "Daily", timezone: "Europe/Istanbul", shell: "df -h" })
    expect(rows).toMatchObject([{ cron: "0 9 * * *", prompt: "digest", name: "Daily", timezone: "Europe/Istanbul", shell: "df -h" }])
    expect(asked).toEqual(["df -h"])
  })

  it("does not store a schedule that never comes, and asks nothing", async () => {
    const { rows, asked, run } = harness()
    for (const cron of ["0 0 31 2 *", "0 0 30 2 *", "61 * * * *", "every day"]) {
      const result = await run({ action: "schedule", cron, prompt: "x", shell: "df -h" })
      expect(result.output).toContain("Nothing was scheduled")
    }
    expect(rows).toEqual([])
    expect(asked).toEqual([])
  })

  it("deletes by name", async () => {
    const { rows, run } = harness()
    await run({ action: "schedule", cron: "0 9 * * *", prompt: "a", name: "A" })
    await run({ action: "schedule", cron: "0 10 * * *", prompt: "b", name: "B" })
    await run({ action: "delete", name: "A" })
    expect(rows.map((row) => row.name)).toEqual(["B"])
  })
})

describe("notices of a recurring task that keeps failing", () => {
  const told = (untilNext: number) =>
    Array.from({ length: 100 }, (_, i) => i + 1).filter((attempts) => failureNoticeDue(attempts, untilNext))
  it("every failure of an hourly task, ever fewer of a frequent one", () => {
    expect(told(60 * 60 * 1000)).toHaveLength(100)
    expect(told(5 * 60 * 1000)).toEqual([1, 2, 3, 4, 8, 16, 32, 64])
  })
})


describe("cron schedule row next run", () => {
  it("reports the scheduler's jittered fire time, not the bare cron match", async () => {
    const { rowFireAt } = await import("../../src/tool/cron")
    const match = new Date(2026, 11, 25, 3, 0, 0)
    const jittered = match.getTime() + 3 * 60_000
    expect(rowFireAt(jittered, match)).toBe(jittered)
  })
  it("falls back to the cron match while the scheduler has none", async () => {
    const { rowFireAt } = await import("../../src/tool/cron")
    const match = new Date(2026, 11, 25, 3, 0, 0)
    expect(rowFireAt(undefined, match)).toBe(match.getTime())
    expect(rowFireAt(Number.POSITIVE_INFINITY, null)).toBeUndefined()
  })
})
