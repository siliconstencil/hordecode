import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../../../fixture/fixture"

const probe = path.join(import.meta.dir, "..", "..", "..", "fixture", "trace-probe.ts")
const pairedKeys = ["HORDECODE_DIRECT_TRACE", "OPENCODE_DIRECT_TRACE"]

async function probeTrace(env: Record<string, string>) {
  await using tmp = await tmpdir()
  const home = path.join(tmp.path, "home")
  await mkdir(home, { recursive: true })
  const base: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    OPENCODE_TEST_HOME: home,
    HORDECODE_HOME: path.join(tmp.path, "global"),
    XDG_DATA_HOME: path.join(tmp.path, "xdg-data"),
    XDG_CACHE_HOME: path.join(tmp.path, "xdg-cache"),
    XDG_CONFIG_HOME: path.join(tmp.path, "xdg-config"),
    XDG_STATE_HOME: path.join(tmp.path, "xdg-state"),
    TMPDIR: tmp.path,
  }
  for (const key of pairedKeys) {
    if (key in env) base[key] = env[key]
    else delete base[key]
  }
  const result = Bun.spawnSync([process.execPath, "run", probe], {
    cwd: path.join(import.meta.dir, "..", "..", "..", ".."),
    env: base,
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(result.exitCode).toBe(0)
  const lines = result.stdout.toString().trim().split("\n")
  return JSON.parse(lines[lines.length - 1]) as { enabled: boolean }
}

describe("direct trace env pairing", () => {
  test("HORDECODE_DIRECT_TRACE enables the trace and vetoes OPENCODE_DIRECT_TRACE", async () => {
    expect((await probeTrace({ HORDECODE_DIRECT_TRACE: "1" })).enabled).toBe(true)
    expect((await probeTrace({ OPENCODE_DIRECT_TRACE: "1" })).enabled).toBe(true)
    expect((await probeTrace({ HORDECODE_DIRECT_TRACE: "0", OPENCODE_DIRECT_TRACE: "" })).enabled).toBe(true)
    expect((await probeTrace({ HORDECODE_DIRECT_TRACE: "", OPENCODE_DIRECT_TRACE: "1" })).enabled).toBe(false)
  })
})
