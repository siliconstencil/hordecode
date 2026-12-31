import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const made: string[] = []
afterEach(async () => {
  for (const dir of made.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

// The log module keeps its state per process, so each case runs in its own one.
async function run(body: string, prepare: (logs: string) => Promise<void>) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "log-file-"))
  made.push(home)
  const logs = path.join(home, "data", "hordecode", "log")
  await fs.mkdir(logs, { recursive: true })
  await prepare(logs)
  const script = `
    const Log = await import(${JSON.stringify(path.resolve(import.meta.dir, "../../src/util/log.ts"))})
    const { Global } = await import("@opencode-ai/global")
    const fs = await import("node:fs/promises")
    ${body}
    await Bun.sleep(300)
    console.log("ALIVE")`
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, "data"), HORDECODE_HOME: "" },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { out, err, code, logs }
}

describe("log file", () => {
  test("a log that cannot be written does not end the process", async () => {
    const result = await run(
      `await fs.rm(Global.Path.log, { recursive: true, force: true })
       await fs.writeFile(Global.Path.log, "not a folder")
       await Log.init({ print: false })
       Log.create({ service: "t" }).info("lost line")`,
      async () => {},
    )
    expect(result.err).toBe("")
    expect(result.out).toContain("ALIVE")
    expect(result.code).toBe(0)
  }, 20_000)

  test("cleanup removes old archives and keeps the log of a session that still runs", async () => {
    const old = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    const result = await run(`await Log.init({ print: false })`, async (logs) => {
      for (let i = 10; i < 25; i++) {
        const file = path.join(logs, `dev.log.2026-12-${i}T000000`)
        await fs.writeFile(file, "old")
        await fs.utimes(file, old, old)
      }
      await fs.writeFile(path.join(logs, "2026-12-28T010101.log"), "running")
    })
    expect(result.out).toContain("ALIVE")
    const left = await fs.readdir(result.logs)
    expect(left).toContain("2026-12-28T010101.log")
    expect(left.filter((name) => name.startsWith("dev.log")).length).toBeLessThan(15)
  }, 20_000)
})
