import { describe, expect, test } from "bun:test"
import { Database as Raw } from "bun:sqlite"
import fs from "fs"
import path from "path"
import { Database } from "../src/storage"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "legacy-busy")
fs.mkdirSync(dir, { recursive: true })

describe("legacy db busy boundary", () => {
  test("classifies lock errors and ignores others", () => {
    expect(Database.isBusyError(Object.assign(new Error("x"), { code: "SQLITE_BUSY" }))).toBe(true)
    expect(Database.isBusyError(Object.assign(new Error("x"), { code: 5 }))).toBe(true)
    expect(Database.isBusyError(Object.assign(new Error("x"), { code: "SQLITE_LOCKED" }))).toBe(true)
    expect(Database.isBusyError(Object.assign(new Error("x"), { cause: { errno: 5 } }))).toBe(true)
    expect(Database.isBusyError(Object.assign(new Error("bad"), { code: "SQLITE_CONSTRAINT" }))).toBe(false)
  })

  // Runs in a child process because storage/db.ts resolves its path once at
  // module load; an in-process test would reuse whatever path another test
  // already bound to the shared module registry.
  test(
    "a transient lock is retried instead of ending the write",
    async () => {
      const file = path.join(dir, `legacy-busy-${Date.now()}.db`)
      const holder = new Raw(file)
      holder.run("PRAGMA journal_mode = WAL")
      holder.run("CREATE TABLE IF NOT EXISTS legacy_busy (id text primary key)")
      holder.run("PRAGMA busy_timeout = 0")
      holder.run("BEGIN IMMEDIATE")

      const proc = Bun.spawn(
        [process.execPath, "run", path.join(import.meta.dir, "fixture", "legacy-busy-child.ts")],
        {
          cwd: path.join(import.meta.dir, ".."),
          env: { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const start = Date.now()
      await Bun.sleep(6500)
      holder.run("COMMIT")
      holder.close()

      const out = await new Response(proc.stdout).text()
      const code = await proc.exited
      const stderr = await new Response(proc.stderr).text()
      if (code !== 0) throw new Error(`child exited ${code}: ${stderr}`)
      expect(Date.now() - start).toBeGreaterThan(6000)
      expect(JSON.parse(out.trim()).ms).toBeGreaterThan(5000)

      const check = new Raw(file)
      const rows = check.prepare("SELECT id FROM legacy_busy").all()
      check.close()
      expect(rows).toEqual([{ id: "a" }])
    },
    60000,
  )

  test(
    "a plain write waits for the lock while an async retry is active",
    async () => {
      const stamp = Date.now()
      const file = path.join(dir, `legacy-busy-plain-${stamp}.db`)
      const marker = path.join(dir, `legacy-busy-plain-${stamp}.marker`)
      const env = { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file }
      const child = (name: string, ...args: string[]) =>
        Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "fixture", name), ...args], {
          cwd: path.join(import.meta.dir, ".."),
          env,
          stdout: "pipe",
          stderr: "pipe",
        })
      if ((await child("legacy-busy-init-child.ts").exited) !== 0) throw new Error("init failed")
      const holder = new Raw(file)
      holder.run("PRAGMA journal_mode = WAL")
      holder.run("CREATE TABLE IF NOT EXISTS legacy_busy (id text primary key)")
      holder.run("BEGIN IMMEDIATE")
      const proc = child("legacy-busy-plain-child.ts", marker)
      try {
        for (let i = 0; i < 200 && !fs.existsSync(marker); i++) await Bun.sleep(50)
        expect(fs.existsSync(marker)).toBe(true)
        await Bun.sleep(1000)
      } finally {
        holder.run("COMMIT")
        holder.close()
      }
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      const last = out.trim().split("\n").at(-1)
      if (!last) throw new Error(err)
      const result = JSON.parse(last) as { plain: string; ms: number; after: number }
      expect(result.plain).toBe("ok")
      expect(result.ms).toBeGreaterThan(300)
      expect(result.after).toBe(5000)
    },
    60000,
  )

  test(
    "async legacy retry keeps busy_timeout at 100 ms while waiting",
    async () => {
      const stamp = Date.now()
      const file = path.join(dir, `legacy-busy-async-${stamp}.db`)
      const marker = path.join(dir, `legacy-busy-async-${stamp}.marker`)
      const env = { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file }
      const init = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "fixture", "legacy-busy-init-child.ts")], {
        cwd: path.join(import.meta.dir, ".."),
        env,
        stdout: "pipe",
        stderr: "pipe",
      })
      if ((await init.exited) !== 0) throw new Error(`init exited: ${await new Response(init.stderr).text()}`)
      const holder = new Raw(file)
      holder.run("PRAGMA journal_mode = WAL")
      holder.run("CREATE TABLE IF NOT EXISTS legacy_busy (id text primary key)")
      holder.run("PRAGMA busy_timeout = 0")
      holder.run("BEGIN IMMEDIATE")

      const proc = Bun.spawn(
        [process.execPath, "run", path.join(import.meta.dir, "fixture", "legacy-busy-async-child.ts"), marker],
        {
          cwd: path.join(import.meta.dir, ".."),
          env,
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      try {
        for (let i = 0; i < 200; i++) {
          if (fs.existsSync(marker)) break
          await Bun.sleep(50)
          if (i === 199) throw new Error("child never reached the async retry sleep")
        }
      } finally {
        holder.run("COMMIT")
        holder.close()
      }

      const out = await new Response(proc.stdout).text()
      const code = await proc.exited
      const stderr = await new Response(proc.stderr).text()
      if (code !== 0) throw new Error(`child exited ${code}: ${stderr}`)
      const result = JSON.parse(out.trim())
      expect(result.during).toBe(100)
      expect(result.after).toBe(5000)
      expect(result.result).toBe("ok")

      const check = new Raw(file)
      const rows = check.prepare("SELECT id FROM legacy_busy").all()
      check.close()
      expect(rows).toEqual([{ id: "a" }])
    },
    60000,
  )

  test(
    "history index migration retries through the labeled legacy transaction",
    async () => {
      const file = path.join(dir, `legacy-migration-${Date.now()}.db`)
      const proc = Bun.spawn(
        [process.execPath, "run", path.join(import.meta.dir, "fixture", "index-migration-busy-child.ts")],
        {
          cwd: path.join(import.meta.dir, ".."),
          env: { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let out = ""
      while (!out.includes("ready")) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error(`child exited before ready: ${await new Response(proc.stderr).text()}`)
        out += decoder.decode(chunk.value)
      }
      const holder = new Raw(file)
      holder.run("PRAGMA busy_timeout = 0")
      holder.run("BEGIN IMMEDIATE")
      proc.stdin.write("go\n")
      await proc.stdin.flush()
      await Bun.sleep(6500)
      holder.run("COMMIT")
      holder.close()
      const remaining = async () => {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          out += decoder.decode(chunk.value)
        }
        return out
      }
      const [stdout, stderr] = await Promise.all([remaining(), new Response(proc.stderr).text()])
      const code = await proc.exited
      if (code !== 0) throw new Error(`child exited ${code}: ${stderr}`)
      expect(JSON.parse(stdout.trim().split("\n").at(-1)!).ms).toBeGreaterThan(4500)
      expect(stderr).toContain("dbx.busy-retry")
      expect(stderr).toContain("label=history.index-migration")
    },
    60000,
  )
})
