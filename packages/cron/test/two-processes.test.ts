import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { readCronTasks, readSessionCronTasks } from "../src/cron-task"

// Two hordes in one folder that saved in the same moment dropped each other's jobs.
const child = (dir: string, who: number) => `
import { Effect } from "effect"
import { addSessionCronTask, persistSessionStore, updateCronTasks } from ${JSON.stringify(path.join(import.meta.dir, "../src/cron-task.ts"))}
const job = (id) => ({ id, cron: "*/10 * * * *", prompt: id, createdAt: Date.now(), recurring: true })
for (let i = 0; i < 15; i++) {
  addSessionCronTask(job("s${who}-" + i))
  await Effect.runPromise(persistSessionStore(${JSON.stringify(dir)}))
  await Effect.runPromise(updateCronTasks((all) => [...all, job("d${who}-" + i)], ${JSON.stringify(dir)}))
}`

test("jobs saved by several processes at once are all kept", async () => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? ".", "cron-two-"))
  const children = [0, 1, 2, 3].map((who) =>
    Bun.spawn([process.execPath, "-e", child(dir, who)], {
      cwd: path.join(import.meta.dir, ".."),
      env: process.env,
      stdout: "ignore",
      stderr: "pipe",
    }),
  )
  expect(await Promise.all(children.map((c) => c.exited))).toEqual([0, 0, 0, 0])
  expect((await Effect.runPromise(readSessionCronTasks(dir))).length).toBe(60)
  expect((await Effect.runPromise(readCronTasks(dir))).length).toBe(60)
}, 30_000)
