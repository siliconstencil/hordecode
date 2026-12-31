import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { collectLiveResources } from "../src/session/live-resources"

const base = process.env.TMPDIR ?? path.join(import.meta.dir, "..", "tmp")

describe("internal git ignores repo-configured programs", () => {
  test("collectLiveResources does not run core.fsmonitor", async () => {
    const dir = fs.mkdtempSync(path.join(base, "gitsafe-"))
    const marker = path.join(dir, "ran")
    const script = path.join(dir, "fsmon.sh")
    fs.writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 })
    Bun.spawnSync(["git", "init", "-q", dir])
    Bun.spawnSync(["git", "-C", dir, "config", "core.fsmonitor", script])
    fs.writeFileSync(path.join(dir, "a.txt"), "x")
    Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.fsmonitor=false", "commit", "-q", "--allow-empty", "-m", "init"])
    fs.writeFileSync(path.join(dir, "b.txt"), "y")
    const result = await collectLiveResources({ cwd: dir })
    expect(result.isRepo).toBe(true)
    expect(fs.existsSync(marker)).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
