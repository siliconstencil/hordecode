import { describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { assertRequestedCwd } from "../src/spawn"

describe("requested cwd validation", () => {
  test("missing directory fails with an error naming the path", () => {
    const missing = join(process.env.TMPDIR || process.cwd(), "spawn-cwd-missing-" + process.pid)
    expect(() => assertRequestedCwd(missing)).toThrow(missing)
    expect(() => assertRequestedCwd(missing)).toThrow(/does not exist|unavailable/)
  })

  test("regular file fails with an error naming the path", () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || process.cwd(), "spawn-cwd-"))
    const file = join(dir, "not-a-dir")
    writeFileSync(file, "x")
    try {
      expect(() => assertRequestedCwd(file)).toThrow(file)
      expect(() => assertRequestedCwd(file)).toThrow(/not a directory|unavailable/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("inaccessible directory fails with an error naming the path", () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || process.cwd(), "spawn-cwd-"))
    const blocked = join(dir, "blocked")
    const inside = join(blocked, "child")
    try {
      mkdirSync(blocked)
      chmodSync(blocked, 0o000)
      expect(() => assertRequestedCwd(inside)).toThrow(inside)
    } finally {
      chmodSync(blocked, 0o700)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("existing accessible directory passes", () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || process.cwd(), "spawn-cwd-"))
    try {
      expect(() => assertRequestedCwd(dir)).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
