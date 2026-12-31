import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, mkdirSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { ConfigWatch } from "../../src/config/watch"

const base = tmpdir()

describe("config watch", () => {
  test("a content change of a config file fires once; an unrelated file does not", async () => {
    mkdirSync(base, { recursive: true })
    const dir = mkdtempSync(path.join(base, "cfgwatch-"))
    writeFileSync(path.join(dir, "hordecode.json"), "{}")
    let fired = 0
    const stop = ConfigWatch.start({ directories: [dir], project: [], onChange: () => fired++ })
    writeFileSync(path.join(dir, "notes.txt"), "x")
    await Bun.sleep(ConfigWatch.QUIET_MS + 300)
    expect(fired).toBe(0)
    writeFileSync(path.join(dir, "hordecode.json"), '{"peer":{"enabled":true}}')
    writeFileSync(path.join(dir, "hordecode.json"), '{"peer":{"enabled":true} }')
    await Bun.sleep(ConfigWatch.QUIET_MS + 300)
    expect(fired).toBe(1)
    writeFileSync(path.join(dir, "hordecode.json"), '{"peer":{"enabled":true} }')
    await Bun.sleep(ConfigWatch.QUIET_MS + 300)
    expect(fired).toBe(1)
    stop()
  })
})
