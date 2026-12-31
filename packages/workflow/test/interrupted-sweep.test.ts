import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  acquireRunOwnership,
  storedOutcome,
  storedStatus,
  sweepInterruptedRuns,
  INTERRUPTED_ERROR,
  type WorkflowRecord,
} from "../src/persistence"

describe("workflow boot sweep", () => {
  test("settles only running rows with no live owner and releases each lease", async () => {
    const marked: string[] = []
    const released: string[] = []
    const settled = await sweepInterruptedRuns({
      listRunning: () => ["wf_dead", "wf_live", "wf_dead2", "wf_done"],
      tryAcquire: async (id) => (id === "wf_live" ? undefined : { release: async () => void released.push(id) }),
      // wf_done finished between the list and the lease: the guarded update changes nothing.
      mark: (id) => {
        marked.push(id)
        return id !== "wf_done"
      },
    })
    expect(settled).toEqual(["wf_dead", "wf_dead2"])
    expect(marked).toEqual(["wf_dead", "wf_dead2", "wf_done"])
    expect(released).toEqual(["wf_dead", "wf_dead2", "wf_done"])
  })

  test("a lease error skips the row", async () => {
    const settled = await sweepInterruptedRuns({
      listRunning: () => ["wf_x"],
      tryAcquire: async () => {
        throw new Error("lock busy")
      },
      mark: () => {
        throw new Error("must not mark")
      },
    })
    expect(settled).toEqual([])
    expect(INTERRUPTED_ERROR.startsWith("interrupted")).toBe(true)
  })

  test("a fresh lease left by a killed process is taken at once; a live lease is not", async () => {
    const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wf-sweep-"))
    try {
      // A child process takes the lease and exits without releasing it (a kill), well inside the 60 s stale window.
      const script = `const { acquireRunOwnership } = await import(${JSON.stringify(path.join(import.meta.dir, "../src/persistence.ts"))}); await acquireRunOwnership("wf_killed", { dir: ${JSON.stringify(dir)} }); process.exit(0)`
      const child = Bun.spawnSync([process.execPath, "-e", script], { env: process.env })
      expect(child.exitCode).toBe(0)
      const live = await acquireRunOwnership("wf_alive", { dir })
      const settled = await sweepInterruptedRuns({
        listRunning: () => ["wf_killed", "wf_alive"],
        tryAcquire: (runID) => acquireRunOwnership(runID, { dir, timeoutMs: 0 }).catch(() => undefined),
        mark: () => true,
      })
      expect(settled).toEqual(["wf_killed"])
      await live.release()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)
})

describe("a run this process does not hold", () => {
  const row = (over: Partial<WorkflowRecord>) =>
    ({ id: "wf_x", name: "x", status: "failed", running: 0, succeeded: 2, failed: 1, ...over }) as WorkflowRecord

  test("an interrupted run tells the agent how to resume it", () => {
    const interrupted = row({ error: INTERRUPTED_ERROR, currentPhase: "Design" })
    expect(storedStatus(interrupted)).toEqual({
      status: "failed",
      agentCount: 3,
      running: 0,
      succeeded: 2,
      failed: 1,
      currentPhase: "Design",
      error: INTERRUPTED_ERROR,
    })
    expect(storedOutcome(interrupted)).toEqual({ status: "failed", error: INTERRUPTED_ERROR })
  })

  test("a run of another process is not called failed or unknown", () => {
    expect(storedStatus(row({ status: "running", running: 1 })).note).toContain("another Hordecode process")
    expect(JSON.stringify(storedOutcome(row({ status: "running" })))).toContain("Cannot wait for wf_x")
  })

  test("a finished run says that its result text is gone", () => {
    expect(storedOutcome(row({ status: "completed" }))).toMatchObject({ status: "completed", result: null })
    expect(storedOutcome(row({ status: "cancelled" }))).toEqual({ status: "cancelled" })
  })
})
