import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

const packageRoot = path.join(import.meta.dir, "..", "..")
const probe = path.join(import.meta.dir, "..", "fixture", "print-logs-env-probe.ts")
const pairedKeys = ["HORDECODE_PRINT_LOGS", "OPENCODE_PRINT_LOGS"]

async function probeCli(entry: string, argv: string[], env: Record<string, string>) {
  await using tmp = await tmpdir()
  const home = path.join(tmp.path, "home")
  const out = path.join(tmp.path, "env.json")
  await mkdir(home, { recursive: true })
  const base: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    OPENCODE_TEST_HOME: home,
    HORDECODE_HOME: path.join(tmp.path, "global"),
    XDG_DATA_HOME: path.join(tmp.path, "xdg-data"),
    XDG_CONFIG_HOME: path.join(tmp.path, "xdg-config"),
    XDG_STATE_HOME: path.join(tmp.path, "xdg-state"),
    XDG_CACHE_HOME: path.join(tmp.path, "xdg-cache"),
    TMPDIR: tmp.path,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_PURE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DB: path.join(tmp.path, "test.db"),
    HORDECODE_DB: path.join(tmp.path, "test.db"),
    ENVFIX_A2_EXIT_PROBE: out,
  }
  for (const key of pairedKeys) {
    if (key in env) base[key] = env[key]
    else delete base[key]
  }
  const result = Bun.spawnSync(
    [process.execPath, "--preload", probe, path.join(packageRoot, "src", entry), ...argv],
    { cwd: packageRoot, env: base, stdout: "pipe", stderr: "pipe", timeout: 30_000 },
  )
  expect(result.exitCode === 0 || result.exitCode === 1).toBe(true)
  return JSON.parse(await Bun.file(out).text()) as { hordecode: string | null; opencode: string | null }
}

describe("--print-logs sets both env names", () => {
  test("index.ts overrides ambient HORDECODE_PRINT_LOGS=0", async () => {
    const env = await probeCli("index.ts", ["--print-logs", "debug", "config"], {
      HORDECODE_PRINT_LOGS: "0",
      OPENCODE_PRINT_LOGS: "0",
    })
    expect(env).toEqual({ hordecode: "1", opencode: "1" })
  })

  test("temporary.ts overrides ambient HORDECODE_PRINT_LOGS=0", async () => {
    const env = await probeCli("temporary.ts", ["--print-logs", "--replay"], {
      HORDECODE_PRINT_LOGS: "0",
      OPENCODE_PRINT_LOGS: "0",
    })
    expect(env).toEqual({ hordecode: "1", opencode: "1" })
  })
})
