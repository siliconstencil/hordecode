import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"

const dir = path.join(process.env.TMPDIR ?? process.cwd(), "dbx-hold")
fs.mkdirSync(dir, { recursive: true })

const fixture = path.join(import.meta.dir, "fixture", "write-hold-child.ts")

function tempDb(name: string) {
  return path.join(dir, `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
}

async function runChild(mode: string, file: string, label: string, ms: number) {
  const proc = Bun.spawn([process.execPath, "run", fixture, mode, file, label, String(ms)], {
    cwd: path.join(import.meta.dir, ".."),
    env: { ...process.env, HORDECODE_DB: file, OPENCODE_DB: file },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const code = await proc.exited
  return { stdout, stderr, code }
}

function holdWarns(stderr: string) {
  return stderr.split("\n").filter((line) => line.includes("WARN") && line.includes("write transaction held lock"))
}

describe("write hold logging", () => {
  test(
    "effect transaction above 2s logs one WARN with its label",
    async () => {
      const label = "test.effect.long"
      const result = await runChild("effect", tempDb("effect-long"), label, 2300)
      expect(result.code).toBe(0)
      const warnings = holdWarns(result.stderr)
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain(`label=${label}`)
      expect(warnings[0]).toMatch(/durationMs=\d+/)
      expect(warnings[0]).toMatch(/pid=\d+/)
    },
    30000,
  )

  test(
    "effect transaction below 2s logs nothing",
    async () => {
      const result = await runChild("effect", tempDb("effect-short"), "test.effect.short", 150)
      expect(result.code).toBe(0)
      expect(holdWarns(result.stderr)).toHaveLength(0)
    },
    30000,
  )

  test(
    "legacy transaction above 2s logs one WARN with its label",
    async () => {
      const label = "test.legacy.long"
      const result = await runChild("legacy", tempDb("legacy-long"), label, 2300)
      expect(result.code).toBe(0)
      const warnings = holdWarns(result.stderr)
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain(`label=${label}`)
      expect(warnings[0]).toMatch(/durationMs=\d+/)
      expect(warnings[0]).toMatch(/pid=\d+/)
    },
    30000,
  )

  test(
    "legacy transaction below 2s logs nothing",
    async () => {
      const result = await runChild("legacy", tempDb("legacy-short"), "test.legacy.short", 150)
      expect(result.code).toBe(0)
      expect(holdWarns(result.stderr)).toHaveLength(0)
    },
    30000,
  )
})
