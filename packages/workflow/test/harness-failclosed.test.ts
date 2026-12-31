import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { evalScript } from "../src/sandbox"
import { parseMeta } from "../src/meta"

const RAW = readFileSync(join(import.meta.dir, "../src/builtin/harness.js"), "utf8")
const parsed = parseMeta(RAW)
if (!parsed.ok) throw new Error(parsed.error)
const SOURCE = parsed.body

const REPORT_PATH = "docs/harness/reports/test.md"
const DEFAULT_GUARD = { branch: "harness/test", baseBranch: "main", headSha: "abc1234", created: true }
const DEFAULT_VERIFY = { typecheck: "ok", tests: { passed: 1, failed: 0 }, build: "skipped", allPassed: true }
const READY_REVIEW = { critical: [], important: [], minor: [], readyToMerge: true }

type RunInput = {
  reviews?: unknown[]
  reconciles?: unknown[]
  verifies?: unknown[]
  integrates?: unknown[]
  implements?: (unknown | null)[]
  guard?: unknown
  isolate?: boolean
  skipBrainstorm?: boolean
  skipReport?: boolean
  finalReportWrites?: boolean
  agentTimeoutMs?: number
  docsDir?: string
  mergeResult?: unknown
  brainstorm?: unknown
  mergeCheck?: unknown
  fixResult?: unknown
}

const runHarness = async (input: RunInput = {}) => {
  const reviews = [...(input.reviews ?? [READY_REVIEW])]
  const reconciles = [...(input.reconciles ?? [])]
  const verifies = [...(input.verifies ?? [DEFAULT_VERIFY, DEFAULT_VERIFY, DEFAULT_VERIFY])]
  const integrates = [...(input.integrates ?? [{ merged: [], conflicts: [], skipped_pristine: [] }])]
  const implementResults = [...(input.implements ?? [])]
  const written = new Map<string, string>()
  const calls: { label: string; replayKey?: string; steps?: number; timeoutMs?: number; phase?: string; prompt?: string }[] = []
  let mergeCalls = 0
  let mergeVerifyCalls = 0
  let fixCalls = 0
  let reconcileCalls = 0
  let implementCalls = 0
  let verifyCalls = 0

  const hooks = {
    phase: () => undefined,
    log: () => undefined,
    glob: (pattern: string) => {
      if (pattern.includes("/specs/")) return ["docs/harness/specs/test.md"]
      if (pattern.includes("/plans/")) return ["docs/harness/plans/test.md"]
      return []
    },
    exists: (path: string) => written.has(path),
    readFile: (path: string) => written.get(path) ?? null,
    writeFile: (path: string, content: string) => {
      written.set(path, content)
      return true
    },
    agent: (prompt: string, opts?: { label?: string; replayKey?: string; steps?: number; timeoutMs?: number; phase?: string }) => {
      const label = opts?.label ?? ""
      calls.push({ label, replayKey: opts?.replayKey, steps: opts?.steps, timeoutMs: opts?.timeoutMs, phase: opts?.phase, prompt })
      if (label === "branch-guard") return input.guard === undefined ? DEFAULT_GUARD : input.guard
      if (label === "brainstorm") return input.brainstorm === undefined ? null : input.brainstorm
      if (label.startsWith("design:")) return { ok: true }
      if (label.startsWith("design-extract:")) return { tasks: [{ id: "T1", description: "d", acceptance: "a" }] }
      if (label.startsWith("implement:")) {
        implementCalls++
        if (input.implements !== undefined && implementResults.length > 0) return implementResults.shift()
        return { ok: true, _worktree: { changed: true, branch: "wt/T1" } }
      }
      if (label === "integrate") return integrates.shift() ?? null
      if (label === "verify") {
        verifyCalls++
        return verifies.shift() ?? null
      }
      if (label === "debug") return { ok: true }
      if (label === "review") return reviews.shift() ?? null
      if (label === "review-reconcile") {
        reconcileCalls++
        return reconciles.shift() ?? null
      }
      if (label.startsWith("fix:")) {
        fixCalls++
        if (input.fixResult !== undefined) return input.fixResult
        return { ok: true, _worktree: { changed: true, branch: "wt/fix" } }
      }
      if (label.startsWith("iteration-report:")) {
        written.set(REPORT_PATH, "# iteration report\n")
        return { ok: true }
      }
      if (label === "final-report" || label === "final-report-retry") {
        if (input.finalReportWrites !== false) written.set(REPORT_PATH, "# final report\nStatus: MERGED\n")
        return { ok: true }
      }
      if (label === "merge") {
        mergeCalls++
        return input.mergeResult === undefined ? { committed: true, action: "commit" } : input.mergeResult
      }
      if (label === "merge-verify") {
        mergeVerifyCalls++
        return input.mergeCheck === undefined ? null : input.mergeCheck
      }
      return null
    },
  }
  const args: Record<string, unknown> = {
    task: "test",
    type: "feature",
    skip_brainstorm: input.skipBrainstorm !== false,
    skip_report: input.skipReport === true,
    isolate_worktrees: input.isolate === true,
  }
  if (input.agentTimeoutMs !== undefined) args.agent_timeout_ms = input.agentTimeoutMs
  if (input.docsDir !== undefined) args._harnessDocsDir = input.docsDir
  const result = await evalScript(SOURCE, hooks as never, { args })
  return {
    result: result as Record<string, unknown>,
    mergeCalls,
    mergeVerifyCalls,
    fixCalls,
    reconcileCalls,
    implementCalls,
    verifyCalls,
    calls,
    written,
    report: written.get(REPORT_PATH) ?? "",
  }
}

describe("harness amendment sentinel", () => {
  const ctx = { projectType: "js", conventions: [], recentChanges: [], relevantFiles: [] }
  test("a 'none ...' amends value is not an amendment", async () => {
    const { calls } = await runHarness({
      skipBrainstorm: false,
      brainstorm: { context: ctx, amends: "none (initial brainstorm; no prior design to amend)" },
    })
    const extract = calls.find((c) => c.label.startsWith("design-extract:"))!
    expect(extract.prompt).not.toContain("Amendment")
  })
  test("a real feature name stays an amendment", async () => {
    const { calls } = await runHarness({ skipBrainstorm: false, brainstorm: { context: ctx, amends: "truncate" } })
    const extract = calls.find((c) => c.label.startsWith("design-extract:"))!
    expect(extract.prompt).toContain("Amendment")
  })
})

describe("harness resume keys", () => {
  test("design-path agents carry a replay key that does not depend on the prompt", async () => {
    const { calls } = await runHarness({ skipBrainstorm: false, brainstorm: { context: { projectType: "js", conventions: [], recentChanges: [], relevantFiles: [] } } })
    for (const label of ["brainstorm", "design-extract:feature"]) {
      const c = calls.find((x) => x.label === label)!
      expect(c.replayKey).toContain("test")
    }
  })
})

describe("harness structured steps", () => {
  test("schema agents keep room for structured-output re-asks", async () => {
    const { calls } = await runHarness()
    const extract = calls.find((c) => c.label.startsWith("design-extract:"))!
    expect(extract.steps).toBeGreaterThanOrEqual(8 + 2)
    const verify = calls.find((c) => c.label === "verify")!
    expect(verify.steps).toBeGreaterThanOrEqual(16)
    const merge = calls.find((c) => c.label === "merge")!
    expect(merge.steps).toBe(10)
  })
})

describe("harness merge result", () => {
  const kept = { committed: false, action: "none", sha: "525afdd633877de513c22b3d28aff317b7da9b26" }

  test("committed=false with a sha that git confirms on the branch is a completed merge", async () => {
    const { result, mergeVerifyCalls } = await runHarness({
      mergeResult: kept,
      mergeCheck: { onBranch: true, beyondBase: true },
    })
    expect(mergeVerifyCalls).toBe(1)
    expect(result.error).toBeUndefined()
    expect(result.mergeVerifiedFromGit).toBe(true)
  })

  test("committed=false with a sha git does not confirm stays merge-failed", async () => {
    const { result, report } = await runHarness({
      mergeResult: kept,
      mergeCheck: { onBranch: true, beyondBase: false },
    })
    expect(result.error).toBe("merge-failed")
    expect(report).toContain("Status: NOT MERGED")
  })

  test("a merge agent with no result is completed when git shows the work committed and nothing left over", async () => {
    const { result, mergeVerifyCalls } = await runHarness({
      mergeResult: null,
      mergeCheck: { onBranch: true, beyondBase: true, clean: true },
    })
    expect(mergeVerifyCalls).toBe(1)
    expect(result.error).toBeUndefined()
    expect(result.mergeVerifiedFromGit).toBe(true)
  })

  test("a merge agent with no result stays merge-failed with uncommitted work or no new commit", async () => {
    for (const mergeCheck of [
      { onBranch: true, beyondBase: true, clean: false },
      { onBranch: true, beyondBase: false, clean: true },
      { onBranch: true, beyondBase: true },
      null,
    ]) {
      const { result, mergeVerifyCalls } = await runHarness({ mergeResult: null, mergeCheck })
      expect(mergeVerifyCalls).toBe(1)
      expect(result.error).toBe("merge-failed")
    }
  })

  test("the merge step is told this workflow has no eval phase and no evidence gate to run", async () => {
    const { calls } = await runHarness()
    expect(calls.some((c) => c.label.includes("eval"))).toBe(false)
    const prompt = calls.find((c) => c.label === "merge")!.prompt!
    expect(prompt).toContain("no eval phase")
    expect(prompt).toContain("harness-gate.sh")
  })

  test("steps whose skill asks for gate evidence are told this workflow has none", async () => {
    const { calls } = await runHarness()
    const prompt = (label: string) => calls.find((c) => c.label === label)!.prompt!
    const verify = prompt("verify")
    expect(verify).toContain("passes no run id")
    expect(verify).toContain("harness-gate.sh")
    // only the gate artifact is waived, never the fresh command run
    expect(verify).toContain("run the real commands")
  })

  test("committed=false without a sha is merge-failed and asks git nothing", async () => {
    const { result, mergeVerifyCalls } = await runHarness({ mergeResult: { committed: false, action: "none" } })
    expect(result.error).toBe("merge-failed")
    expect(mergeVerifyCalls).toBe(0)
  })

  test("committed=true needs no git check", async () => {
    const { result, mergeVerifyCalls } = await runHarness()
    expect(result.error).toBeUndefined()
    expect(mergeVerifyCalls).toBe(0)
  })
})

describe("harness pipeline gates", () => {
  test("missing initial review writes NOT MERGED report and does not merge", async () => {
    const { result, mergeCalls, report } = await runHarness({ reviews: [null] })
    expect(result.error).toBe("review-failed")
    expect(String(result.message)).toContain("review failed")
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("review-failed")
  })

  test("malformed review fails closed with report", async () => {
    const { result, mergeCalls, report } = await runHarness({ reviews: [{ critical: [], important: [] }] })
    expect(result.error).toBe("review-failed")
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
  })

  test("not-ready verdict without blockers gets one reconcile round", async () => {
    const notReady = { critical: [], important: ["deferred"], minor: [], readyToMerge: false }
    const { result, mergeCalls, reconcileCalls } = await runHarness({
      reviews: [notReady],
      reconciles: [READY_REVIEW],
    })
    expect(result.error).toBeUndefined()
    expect(reconcileCalls).toBe(1)
    expect(mergeCalls).toBe(1)
  })

  test("still inconsistent after reconcile is NOT MERGED with report", async () => {
    const notReady = { critical: [], important: [], minor: [], readyToMerge: false }
    const { result, mergeCalls, reconcileCalls, report } = await runHarness({
      reviews: [notReady],
      reconciles: [notReady, READY_REVIEW],
    })
    expect(result.error).toBe("not-merged")
    expect(result.reason).toBe("verdict-without-blockers")
    expect(reconcileCalls).toBe(1)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
  })

  test("reconcile promotes a critical finding into the bounded fix loop", async () => {
    const notReady = { critical: [], important: [], minor: [], readyToMerge: false }
    const blocked = { critical: ["spec unmet"], important: [], minor: [], readyToMerge: false }
    const { result, mergeCalls, fixCalls, reconcileCalls } = await runHarness({
      reviews: [notReady, READY_REVIEW],
      reconciles: [blocked],
    })
    expect(result.error).toBeUndefined()
    expect(reconcileCalls).toBe(1)
    expect(fixCalls).toBe(1)
    expect(mergeCalls).toBe(1)
  })

  test("a fix step without a result is named in the result of a merged run", async () => {
    const blocked = { critical: ["bug"], important: [], minor: [], readyToMerge: false }
    const failed = await runHarness({ reviews: [blocked, READY_REVIEW], fixResult: null })
    expect(failed.mergeCalls).toBe(1)
    expect(Object.keys(failed.result)[0]).toBe("warning")
    expect(failed.result.warning).toContain("fix-0 (attempt 1)")
    expect((await runHarness({ reviews: [blocked, READY_REVIEW] })).result.warning).toBeUndefined()
  })

  test("failed re-verify after review fix never merges and writes report", async () => {
    const failedVerify = { typecheck: "fail", tests: { passed: 0, failed: 1 }, build: "skipped", allPassed: false }
    const blocked = { critical: ["bug"], important: [], minor: [], readyToMerge: false }
    const { result, mergeCalls, verifyCalls, fixCalls, report } = await runHarness({
      reviews: [blocked],
      verifies: [DEFAULT_VERIFY, failedVerify],
    })
    expect(result.error).toBe("reverify-failed")
    expect(result.readyToMerge).toBe(false)
    expect(verifyCalls).toBe(2)
    expect(fixCalls).toBe(1)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("re-verify-failed")
  })

  test("critical findings remaining after bounded fixes are NOT MERGED with report", async () => {
    const blocked = { critical: ["bug"], important: [], minor: [], readyToMerge: false }
    const { result, mergeCalls, fixCalls, report } = await runHarness({
      reviews: [blocked, blocked, blocked],
    })
    expect(result.error).toBe("criticals-remain")
    expect(result.readyToMerge).toBe(false)
    expect(fixCalls).toBe(2)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
  })

  test("null implement agent aborts the batch and retries at harness level", async () => {
    const { result, mergeCalls, implementCalls } = await runHarness({ implements: [null] })
    expect(result.error).toBeUndefined()
    expect(implementCalls).toBe(2)
    expect(mergeCalls).toBe(1)
  })

  test("null implement agent on every attempt fails visibly without merge", async () => {
    const { result, mergeCalls, implementCalls, report } = await runHarness({ implements: [null, null, null] })
    expect(result.error).toBe("implement-failed")
    expect(implementCalls).toBe(3)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("implement-failed")
  })

  test("null integrate result fails visibly with report", async () => {
    const { result, mergeCalls, report } = await runHarness({
      isolate: true,
      integrates: [null],
      reviews: [],
    })
    expect(result.error).toBe("integrate-failed")
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("integrate-failed")
  })

  test("agent timeout returning null fails as verify-exhausted with report", async () => {
    const { result, mergeCalls, verifyCalls, report } = await runHarness({
      verifies: [null, null, null],
      reviews: [],
    })
    expect(result.error).toBe("verify-exhausted")
    expect(verifyCalls).toBe(3)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("verify-exhausted")
  })

  test("null brainstorm fails visibly with report", async () => {
    const { result, mergeCalls, implementCalls, report } = await runHarness({
      skipBrainstorm: false,
      reviews: [],
    })
    expect(result.error).toBe("brainstorm-failed")
    expect(implementCalls).toBe(0)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("brainstorm-failed")
  })

  test("default-branch guard refuses to proceed and writes report", async () => {
    const { result, mergeCalls, implementCalls, report } = await runHarness({
      guard: { branch: "main", baseBranch: "main", headSha: "abc1234", created: false },
      reviews: [],
    })
    expect(result.error).toBe("branch-guard-failed")
    expect(implementCalls).toBe(0)
    expect(mergeCalls).toBe(0)
    expect(report).toContain("Status: NOT MERGED")
    expect(report).toContain("branch-guard-failed")
  })

  test("configured docs dir reaches the first child prompt", async () => {
    const { calls } = await runHarness({ docsDir: "wire2docs" })
    expect(calls[0]?.label).toBe("branch-guard")
    expect(calls[0]?.prompt).toContain("<harness_docs_dir>")
    expect(calls[0]?.prompt).toContain("wire2docs/specs")
  })

  test("branch guard runs first and every agent call receives bounded timeoutMs", async () => {
    const { result, calls, mergeCalls } = await runHarness()
    expect(result.error).toBeUndefined()
    expect(mergeCalls).toBe(1)
    expect(calls[0]?.label).toBe("branch-guard")
    expect(calls.length).toBeGreaterThan(3)
    for (const c of calls) {
      expect(typeof c.timeoutMs).toBe("number")
      expect(c.timeoutMs).toBeGreaterThan(0)
      expect(c.timeoutMs).toBeLessThanOrEqual(12 * 60 * 60 * 1000)
    }
  })

  test("agent_timeout_ms is clamped to the workflow script deadline", async () => {
    const { calls } = await runHarness({ agentTimeoutMs: 99 * 60 * 60 * 1000 })
    expect(calls[0]?.timeoutMs).toBe(12 * 60 * 60 * 1000)
  })

  test("final report agent null twice produces fallback report before merge", async () => {
    const { result, mergeCalls, report } = await runHarness({ finalReportWrites: false })
    expect(result.error).toBeUndefined()
    expect(mergeCalls).toBe(1)
    expect(report).toContain("Status: MERGED")
    expect(report).toContain("final-report fallback")
  })

  test("valid review flow still merges with readyToMerge=true", async () => {
    const { result, mergeCalls } = await runHarness()
    expect(result.error).toBeUndefined()
    expect(mergeCalls).toBe(1)
  })
})
