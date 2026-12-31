import { expect, setSystemTime, test } from "bun:test"
import { Effect } from "effect"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import { type CronTask, writeCronTasks } from "../src/cron-task"
import { OWNER_RETRY_MS, Scheduler, defaultLayer } from "../src/scheduler"

// A second horde in the same directory: the first process owns the file tasks and then goes away.
for (const signal of ["SIGKILL", "release"] as const)
  test(`the remaining scheduler takes over file tasks after the owner is gone (${signal})`, async () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? ".", "cron-handover-"))
    const now = Date.now()
    const task: CronTask = {
      id: "handover",
      cron: "* * * * *",
      prompt: "ping",
      createdAt: now - 10 * 60_000,
      recurring: true,
      durable: true,
    }
    await Effect.runPromise(writeCronTasks([task], dir))
    const owner = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { Effect } = await import("effect")
         const lock = await import(${JSON.stringify(join(import.meta.dir, "../src/cron-lock.ts"))})
         const dir = ${JSON.stringify(dir)}
         process.stdout.write(String(await Effect.runPromise(lock.tryAcquireSchedulerLock({ dir }))) + "\\n")
         for await (const _ of process.stdin) break
         await Effect.runPromise(lock.releaseSchedulerLock({ dir }))
         process.exit(0)`,
      ],
      { cwd: join(import.meta.dir, ".."), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    )
    const first = await owner.stdout.getReader().read()
    expect(new TextDecoder().decode(first.value)).toBe("true\n")

    const fired: string[] = []
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* Scheduler
          yield* scheduler.start({
            workspaceRoot: dir,
            dir,
            sessionID: "ses_second",
            isLoading: () => false,
            isKilled: () => false,
            onFire: (item: CronTask) => {
              fired.push(item.id)
            },
            onLoopEnded: () => undefined,
          })
          yield* scheduler.tickOnce()
          setSystemTime(now + OWNER_RETRY_MS + 1_000)
          yield* scheduler.tickOnce()
          // The owner still lives: nothing may fire here, retry or not.
          expect(fired).toEqual([])

          if (signal === "SIGKILL") owner.kill("SIGKILL")
          else {
            owner.stdin.write("go\n")
            owner.stdin.end()
          }
          yield* Effect.promise(() => owner.exited)
          setSystemTime(now + 2 * OWNER_RETRY_MS + 2_000)
          yield* scheduler.tickOnce()
          yield* scheduler.tickOnce()
          expect(fired).toEqual(["handover"])
          yield* scheduler.stop()
        }).pipe(Effect.provide(defaultLayer)),
      )
    } finally {
      setSystemTime()
      owner.kill("SIGKILL")
    }
  })
