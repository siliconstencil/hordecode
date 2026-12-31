import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { acquireRunOwnership } from "../src/persistence"

const tempDir = () =>
  mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || os.tmpdir(), "workflow-ownership-"))

describe("workflow persistence ownership", () => {
  it("rejects a concurrent acquirer until the owner releases its lease", async () => {
    const dir = tempDir()
    try {
      const first = await acquireRunOwnership("wf_locktest", { dir })
      await expect(acquireRunOwnership("wf_locktest", { dir })).rejects.toThrow("Timed out waiting for lock")
      await first.release()
      const second = await acquireRunOwnership("wf_locktest", { dir })
      await second.release()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("wires cross-process ownership into resume", () => {
    const source = readFileSync(path.join(import.meta.dir, "../src/runtime.ts"), "utf8")
    expect(source).toContain("acquireRunOwnership(input.runID)")
  })

  it("logs persistence write failures instead of silently ignoring them", () => {
    const source = readFileSync(path.join(import.meta.dir, "../src/runtime.ts"), "utf8")
    expect(source).toContain("workflow persistence write failed")
  })
})

describe("journal key", () => {
  const { journalKeyBase } = require("../src/persistence") as typeof import("../src/persistence")
  it("ignores the prompt when a replay key is given, so a resumed run finds its result", () => {
    const a = journalKeyBase("plan docs: none", { phase: "Design", replayKey: "design-extract:t" })
    const b = journalKeyBase("plan docs: plan.md", { phase: "Design", replayKey: "design-extract:t" })
    expect(a).toBe(b)
  })
  it("still separates calls with different replay keys and keeps prompt keys without one", () => {
    expect(journalKeyBase("p", { replayKey: "a" })).not.toBe(journalKeyBase("p", { replayKey: "b" }))
    expect(journalKeyBase("p1", {})).not.toBe(journalKeyBase("p2", {}))
    expect(journalKeyBase("p", {})).toBe(journalKeyBase("p", { replayKey: "" }))
  })
})
