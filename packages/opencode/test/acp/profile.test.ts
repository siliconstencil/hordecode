import { describe, expect, test } from "bun:test"
import path from "node:path"

const probe = path.join(import.meta.dir, "..", "fixture", "acp-profile-probe.ts")
const pairedKeys = ["HORDECODE_ACP_PROFILE", "OPENCODE_ACP_PROFILE"]

function probeProfile(env: Record<string, string>) {
  const base: Record<string, string | undefined> = { ...process.env }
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
  return result.stderr.toString()
}

describe("acp profile env pairing", () => {
  test("HORDECODE_ACP_PROFILE=1 enables profile marks and wins over OPENCODE_ACP_PROFILE", () => {
    expect(probeProfile({ HORDECODE_ACP_PROFILE: "1" })).toContain("[acp-profile] probe")
    expect(probeProfile({ OPENCODE_ACP_PROFILE: "1" })).toContain("[acp-profile] probe")
    expect(probeProfile({ HORDECODE_ACP_PROFILE: "0", OPENCODE_ACP_PROFILE: "1" })).not.toContain("[acp-profile] probe")
    expect(probeProfile({ HORDECODE_ACP_PROFILE: "1", OPENCODE_ACP_PROFILE: "0" })).toContain("[acp-profile] probe")
  })
})
