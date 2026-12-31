import { beforeEach, describe, expect, test } from "bun:test"
import { TaskContract } from "../src/index"
import { CONTRACT_DECISIONS } from "../src/contract-decisions"

const sid = "ses_contract_store"
const spec = { objective: "o", criteria: ["true", "false"], protect: [], unattended: false }

beforeEach(() => TaskContract.__resetForTest())

describe("parseSpec", () => {
  test("splits objective, criteria and protect paths on newlines and ' ;; '", () => {
    const spec = TaskContract.parseSpec("Fix parser ;; bun test ;; ./check.sh --strict\nprotect: fixtures")
    expect(spec).toEqual({ objective: "Fix parser", criteria: ["bun test", "./check.sh --strict"], protect: ["fixtures"], unattended: false, checkpoint: false, baseline: true, caps: {} })
  })

  test("rejects a missing objective, missing criteria and an empty protect path", () => {
    expect(TaskContract.parseSpec("   ")).toBe("A contract needs an objective.")
    expect(TaskContract.parseSpec("only an objective")).toContain("at least one criterion")
    expect(TaskContract.parseSpec("obj ;; cmd ;; protect:")).toContain("needs a path")
  })

  test("a command that contains ';;' without spaces stays one criterion", () => {
    expect(TaskContract.parseSpec("obj ;; case x in a) echo;; esac")).toEqual({
      objective: "obj",
      criteria: ["case x in a) echo;; esac"],
      protect: [],
      unattended: false,
      checkpoint: false,
      baseline: true,
      caps: {},
    })
  })
})

describe("unattended flag and envelope constants", () => {
  const decisions = CONTRACT_DECISIONS as unknown as Record<string, unknown>
  const withConstants = (patch: Record<string, unknown>, run: () => void) => {
    const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, decisions[k]]))
    Object.assign(decisions, patch)
    try {
      run()
    } finally {
      Object.assign(decisions, saved)
    }
  }

  test("a bare 'unattended' segment sets the flag and is not a criterion; default is attended", () => {
    expect(TaskContract.parseSpec("obj ;; bun test ;; unattended")).toEqual({ objective: "obj", criteria: ["bun test"], protect: [], unattended: true, checkpoint: false, baseline: true, caps: {} })
    expect((TaskContract.parseSpec("obj ;; bun test") as TaskContract.Spec).unattended).toBe(false)
  })

  test("the unattended constant is the default of the flag", () => {
    withConstants({ unattended: true }, () => expect((TaskContract.parseSpec("obj ;; bun test") as TaskContract.Spec).unattended).toBe(true))
  })

  test("all constants default to OFF: no caps, no checkpoint, attended", () => {
    expect([CONTRACT_DECISIONS.maxWallMs, CONTRACT_DECISIONS.maxToolCalls, CONTRACT_DECISIONS.maxCostUsd]).toEqual([0, 0, 0])
    expect([CONTRACT_DECISIONS.checkpointRef, CONTRACT_DECISIONS.unattended]).toEqual([false, false])
    expect(TaskContract.arm({ session_id: sid, spec, protected_hashes: {} }).envelope).toEqual({ max_react: CONTRACT_DECISIONS.maxReact })
  })

  test("protection defaults: a new test file is allowed, package.json test scripts are protected, violations fail", () => {
    expect([CONTRACT_DECISIONS.allowAddedTests, CONTRACT_DECISIONS.protectScripts, CONTRACT_DECISIONS.protectRunnerConfigs, CONTRACT_DECISIONS.testBaseline, CONTRACT_DECISIONS.onIntegrityViolation]).toEqual([true, true, true, true, "fail"])
  })

  test("arm records arm-time warnings only when there are some", () => {
    expect(TaskContract.arm({ session_id: sid, spec, protected_hashes: {}, warnings: ["w1"] }).baseline.warnings).toEqual(["w1"])
    expect(TaskContract.arm({ session_id: sid, spec, protected_hashes: {}, warnings: [] }).baseline.warnings).toBeUndefined()
  })

  test("a constant above 0 is copied into the envelope at arm time and survives a later flip", () => {
    withConstants({ maxWallMs: 60_000, maxToolCalls: 40, maxCostUsd: 2.5 }, () => {
      const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
      expect(c.envelope).toEqual({ max_react: CONTRACT_DECISIONS.maxReact, max_wall_ms: 60_000, max_tool_calls: 40, max_cost_usd: 2.5 })
    })
    expect(TaskContract.get(sid)!.envelope.max_cost_usd).toBe(2.5)
  })

  test("arm records the checkpoint sha or the skip reason, and the approval time", () => {
    const sha = "a".repeat(40)
    const ok = TaskContract.arm({ session_id: sid, spec, protected_hashes: {}, git_checkpoint: { ref: "refs/hordecode/contract/x", sha }, approved_at: 7 })
    expect([ok.baseline.git_checkpoint, ok.approved_at]).toEqual([{ ref: "refs/hordecode/contract/x", sha }, 7])
    const skipped = TaskContract.arm({ session_id: sid, spec, protected_hashes: {}, git_checkpoint: { skipped: "no commit" } })
    expect([skipped.baseline.git_checkpoint, skipped.baseline.git_checkpoint_skipped]).toEqual([undefined, "no commit"])
  })
})

describe("parseSpec: caps, checkpoint, keywords", () => {
  test("cap segments set wall (with unit), tools and cost", () => {
    expect(TaskContract.parseSpec("obj ;; bun test ;; cap: wall 90m ;; cap: tools 40 ;; cap: cost $2.5")).toMatchObject({
      criteria: ["bun test"],
      caps: { wall_ms: 5_400_000, tool_calls: 40, cost_usd: 2.5 },
    })
    expect((TaskContract.parseSpec("o ;; c ;; cap: wall 30s") as TaskContract.Spec).caps).toEqual({ wall_ms: 30_000 })
    expect((TaskContract.parseSpec("o ;; c ;; cap: wall 2h") as TaskContract.Spec).caps).toEqual({ wall_ms: 7_200_000 })
    expect((TaskContract.parseSpec("o ;; c ;; CAP: Tools 3") as TaskContract.Spec).caps).toEqual({ tool_calls: 3 })
  })

  test("bad or repeated caps are rejected with a message, never armed with a guess", () => {
    for (const bad of ["cap: wall 90", "cap: wall 0m", "cap: tools 0", "cap: tools 1.5", "cap: cost 0", "cap: cost abc", "cap: speed 3", "cap: tools"])
      expect(typeof TaskContract.parseSpec(`o ;; c ;; ${bad}`)).toBe("string")
    expect(TaskContract.parseSpec("o ;; c ;; cap: tools 1 ;; cap: tools 2")).toBe("cap: tools is given twice.")
  })

  test("checkpoint and unattended are keywords in any case and never criteria", () => {
    expect(TaskContract.parseSpec("o ;; c ;; Checkpoint ;; UNATTENDED")).toMatchObject({ criteria: ["c"], checkpoint: true, unattended: true })
  })

  test("a keyword or prefix as the first segment is rejected instead of becoming the objective", () => {
    expect(TaskContract.parseSpec("unattended ;; c")).toBe('The first segment is the objective, got "unattended".')
    expect(TaskContract.parseSpec("cap: tools 3 ;; c")).toContain("The first segment is the objective")
  })

  test("defaults: no caps, no checkpoint, attended, baseline on", () => {
    expect(TaskContract.parseSpec("o ;; c")).toMatchObject({ caps: {}, checkpoint: false, unattended: false, baseline: true })
  })

  test("no-baseline (any case) turns the arm-time baseline off and is never a criterion", () => {
    expect(TaskContract.parseSpec("o ;; c ;; No-Baseline")).toMatchObject({ criteria: ["c"], baseline: false })
    expect(TaskContract.parseSpec("no-baseline ;; c")).toBe('The first segment is the objective, got "no-baseline".')
  })
})

describe("usage ledger", () => {
  test("arm starts at zero and recordUsage only ever raises the totals", () => {
    const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    expect(c.usage).toEqual({ tool_calls: 0, cost_usd: 0 })
    expect(TaskContract.recordUsage(sid, { tool_calls: 10, cost_usd: 2 })!.usage).toEqual({ tool_calls: 10, cost_usd: 2 })
    expect(TaskContract.recordUsage(sid, { tool_calls: 3, cost_usd: 1 })!.usage).toEqual({ tool_calls: 10, cost_usd: 2 })
    expect(TaskContract.recordUsage(sid, { tool_calls: 12, cost_usd: 1 })!.usage).toEqual({ tool_calls: 12, cost_usd: 2 })
    expect(TaskContract.get(sid)!.usage).toEqual({ tool_calls: 12, cost_usd: 2 })
  })

  test("setCheckpoint records the sha or the skip reason", () => {
    TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    expect(TaskContract.setCheckpoint(sid, { ref: "refs/x", sha: "a".repeat(40) })!.baseline.git_checkpoint).toEqual({ ref: "refs/x", sha: "a".repeat(40) })
    expect(TaskContract.setCheckpoint(sid, { skipped: "no commit" })!.baseline.git_checkpoint_skipped).toBe("no commit")
  })
})

describe("baseline and approvals", () => {
  test("setBaseline records a test count or the reason there is none, per criterion", () => {
    TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    expect(TaskContract.get(sid)!.criteria.every((k) => k.baseline === undefined)).toBe(true)
    TaskContract.setBaseline(sid, "C1", { tests_run: 12, tests_passed: 10, tool: "bun" })
    TaskContract.setBaseline(sid, "C2", { none: "output is not a recognized test summary" })
    expect(TaskContract.get(sid)!.criteria.map((k) => k.baseline)).toEqual([
      { tests_run: 12, tests_passed: 10, tool: "bun" },
      { none: "output is not a recognized test summary" },
    ])
  })

  test("a contract starts with no approved commands, arm keeps the approved list it is given", () => {
    expect(TaskContract.arm({ session_id: sid, spec, protected_hashes: {} }).approved_commands).toEqual([])
    expect(TaskContract.arm({ session_id: sid, spec, protected_hashes: {}, approved_commands: ["true"] }).approved_commands).toEqual(["true"])
  })

  test("the re-entry text carries the test-count note of a run that exited 0", () => {
    const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    const text = TaskContract.reentryText({ ...c, reentries: 1 }, [
      {
        criterion: c.criteria[0]!,
        evidence: { criterion_id: "C1", attempt: 1, exit_code: 0, timed_out: false, output_sha256: "x", started_at: 1, duration_ms: 1, note: "tests run dropped from 3 to 1" },
        output: "ok",
      },
    ])
    expect(text).toContain("C1 `true` exited with code 0, but the test check failed: tests run dropped from 3 to 1")
  })
})

describe("store", () => {
  test("arm creates an active contract with pending criteria and the default cap", () => {
    const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: { "a.test.ts": "h" } })
    expect(c.status).toBe("active")
    expect(c.criteria.map((k) => [k.id, k.state])).toEqual([["C1", "pending"], ["C2", "pending"]])
    expect(c.envelope.max_react).toBe(CONTRACT_DECISIONS.maxReact)
    expect(TaskContract.get(sid)).toEqual(c)
  })

  test("record, bumpReentry and finish update only their own fields", () => {
    TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    const evidence = { criterion_id: "C1", attempt: 1, exit_code: 0, timed_out: false, output_sha256: "x", started_at: 1, duration_ms: 2 }
    TaskContract.record(sid, "C1", "passed", evidence)
    TaskContract.bumpReentry(sid)
    const done = TaskContract.finish(sid, "blocked", "why")!
    expect(done.criteria[0]!.state).toBe("passed")
    expect(done.criteria[1]!.state).toBe("pending")
    expect(done.evidence).toEqual([evidence])
    expect(done.reentries).toBe(1)
    expect([done.status, done.reason]).toEqual(["blocked", "why"])
  })

  test("updates on a session without a contract are no-ops", () => {
    expect(TaskContract.record(sid, "C1", "passed")).toBeUndefined()
    expect(TaskContract.finish(sid, "verified", "x")).toBeUndefined()
    expect(TaskContract.get(sid)).toBeUndefined()
  })

  test("disarm removes the record", () => {
    TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    expect(TaskContract.disarm(sid)).toBe(true)
    expect(TaskContract.get(sid)).toBeUndefined()
  })
})

describe("reentryText", () => {
  test("names the command, exit code, output tail and the re-entry count", () => {
    const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: {} })
    const text = TaskContract.reentryText(
      { ...c, reentries: 1 },
      [
        {
          criterion: c.criteria[1]!,
          evidence: { criterion_id: "C2", attempt: 1, exit_code: 3, timed_out: false, output_sha256: "x", started_at: 1, duration_ms: 1 },
          output: "boom",
        },
      ],
      ["modified: a.test.ts"],
    )
    expect(text).toContain("C2 `false` exited with code 3")
    expect(text).toContain("| boom")
    expect(text).toContain("modified: a.test.ts")
    expect(text).toContain(`Re-entry 1 of ${CONTRACT_DECISIONS.maxReact}`)
  })
})


describe("TUI summary (UXEYE G12)", () => {
  test("summary is compact and changedSince reports each change once", () => {
    expect(TaskContract.summary(sid)).toBeUndefined()
    expect(TaskContract.changedSince(sid)).toBeUndefined()
    const c = TaskContract.arm({ session_id: sid, spec, protected_hashes: { a: "h" }, now: 1 })
    expect(TaskContract.summary(sid)).toEqual({ id: c.id, objective: "o", status: "active", passed: 0, total: 2, reentries: 0, unattended: false })
    expect(TaskContract.changedSince(sid)).toBeDefined()
    expect(TaskContract.changedSince(sid)).toBeUndefined()
    TaskContract.record(sid, "C1", "passed")
    TaskContract.finish(sid, "blocked", "cap")
    expect(TaskContract.changedSince(sid)).toBeDefined()
    expect(TaskContract.summary(sid)).toMatchObject({ status: "blocked", reason: "cap", passed: 1 })
    TaskContract.disarm(sid)
    expect(TaskContract.changedSince(sid)).toBeDefined()
    expect(TaskContract.summary(sid)).toBeUndefined()
  })
})
