import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const probe = path.join(import.meta.dir, "..", "fixture", "logging-print.ts")
const pairedKeys = ["HORDECODE_PRINT_LOGS", "OPENCODE_PRINT_LOGS"]

async function loggerCount(env: Record<string, string>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "envfixa-logging-"))
  const home = path.join(dir, "home")
  await mkdir(home, { recursive: true })
  try {
    const base: Record<string, string | undefined> = {
      ...process.env,
      HOME: home,
      OPENCODE_TEST_HOME: home,
      HORDECODE_HOME: path.join(dir, "global"),
      XDG_DATA_HOME: path.join(dir, "xdg-data"),
      XDG_CACHE_HOME: path.join(dir, "xdg-cache"),
      XDG_CONFIG_HOME: path.join(dir, "xdg-config"),
      XDG_STATE_HOME: path.join(dir, "xdg-state"),
      TMPDIR: dir,
    }
    for (const key of pairedKeys) {
      if (key in env) base[key] = env[key]
      else delete base[key]
    }
    const result = Bun.spawnSync([process.execPath, "run", probe], {
      cwd: path.join(import.meta.dir, "..", ".."),
      env: base,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(result.exitCode).toBe(0)
    const lines = result.stdout.toString().trim().split("\n")
    return (JSON.parse(lines[lines.length - 1]) as { count: number }).count
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe("logging env pairing", () => {
  test("loggers includes stderr when HORDECODE_PRINT_LOGS=1", async () => {
    expect(await loggerCount({ HORDECODE_PRINT_LOGS: "1" })).toBe(2)
  })

  test("loggers keeps stderr off when HORDECODE_PRINT_LOGS=0 vetoes OPENCODE_PRINT_LOGS=1", async () => {
    expect(await loggerCount({ HORDECODE_PRINT_LOGS: "0", OPENCODE_PRINT_LOGS: "1" })).toBe(1)
  })

  test("loggers reads OPENCODE_PRINT_LOGS as fallback", async () => {
    expect(await loggerCount({ OPENCODE_PRINT_LOGS: "1" })).toBe(2)
  })
})
