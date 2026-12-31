import { describe, expect, test } from "bun:test"
import { spawn } from "bun"
import fs from "fs/promises"
import os from "os"
import path from "path"

const ROUNDS = 50

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index]
}

async function waitFor(file: string, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (!(await fs.stat(file).then(() => true).catch(() => false))) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`)
    await new Promise((r) => setTimeout(r, 1))
  }
}

describe("memory file cross-process lock", () => {
  // hashline_edit and multiedit took no cross-process lock before 0.1.9.
  for (const tool of ["edit", "multiedit", "hashline_edit"] as const) test(
    `two processes using ${tool} on one memory file never silently lose an update`,
    async () => {
      const root = (process.env.TMPDIR ?? os.tmpdir()) + "/memlock-test-" + tool + "-" + process.pid + "-" + Date.now()
      const home = path.join(root, "home")
      const projectDir = path.join(root, "project")
      const barrierDir = path.join(root, "barrier")
      const resultPath = path.join(root, "results.jsonl")
      const filePath = path.join(home, "data", "memory", "projects", "proj", "MEMORY.md")
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      await fs.mkdir(projectDir, { recursive: true })
      await fs.mkdir(barrierDir, { recursive: true })
      await fs.writeFile(resultPath, "")
      const padding = Array.from({ length: 800 }, (_, i) => `- padding line ${i} ${"x".repeat(80)}`).join("\n")
      await fs.writeFile(filePath, `# Memory\n${padding}\nEND-MARKER\n`)

      const worker = path.join(import.meta.dir, "..", "fixture", "memory-lock-worker.ts")
      const sides = ["A", "B"] as const
      const procs = sides.map((side) =>
        spawn([process.execPath, worker, JSON.stringify({ tool, filePath, side, rounds: ROUNDS, barrierDir, resultPath, projectDir })], {
          cwd: path.join(import.meta.dir, "..", ".."),
          env: { ...process.env, HORDECODE_HOME: home },
          stdout: "pipe",
          stderr: "pipe",
        }),
      )

      const lostRounds: number[] = []
      let failed: unknown
      try {
        for (let round = 0; round < ROUNDS; round++) {
          await Promise.all(sides.map((side) => waitFor(path.join(barrierDir, `ready-${round}-${side}`))))
          await fs.writeFile(path.join(barrierDir, `go-${round}`), "go")
          await Promise.all(sides.map((side) => waitFor(path.join(barrierDir, `done-${round}-${side}`))))
          const content = await fs.readFile(filePath, "utf-8")
          const bothOk = (
            await fs.readFile(resultPath, "utf-8")
          )
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { side: string; round: number; ok: boolean; ms: number; error: string })
            .filter((row) => row.round === round)
          const ok = bothOk.filter((row) => row.ok).length
          const present = sides.filter((side) => content.includes(`${side}-R${round}\n`)).length
          if (ok === 2 && present < 2) lostRounds.push(round)
        }
      } catch (err) {
        failed = err
        throw err
      } finally {
        if (failed) for (const proc of procs) if (proc.exitCode === null) proc.kill()
        const exits = await Promise.all(procs.map((proc) => proc.exited))
        const stderr = await Promise.all(procs.map((proc) => new Response(proc.stderr).text()))
        if (exits.some((code) => code !== 0)) {
          throw new Error(`worker exit ${exits.join(",")}: ${stderr.join("\n")}`)
        }
      }

      const rows = (await fs.readFile(resultPath, "utf-8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { side: string; round: number; ok: boolean; ms: number; error: string })
      const okRows = rows.filter((row) => row.ok).map((row) => row.ms).sort((a, b) => a - b)
      const rejected = rows.filter((row) => !row.ok)
      const summary = {
        rounds: ROUNDS,
        attempts: rows.length,
        ok: okRows.length,
        rejected: rejected.length,
        silentLost: lostRounds.length,
        lostRounds,
        p50ms: Number(percentile(okRows, 50).toFixed(2)),
        p95ms: Number(percentile(okRows, 95).toFixed(2)),
        sampleError: rejected[0]?.error ?? "",
      }
      console.log(`MEMLOCK_RESULT ${tool} ` + JSON.stringify(summary))
      expect(summary.ok).toBeGreaterThanOrEqual(ROUNDS)
      expect(summary.silentLost).toBe(0)
    },
    60000,
  )
})
