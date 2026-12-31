import { describe, expect, spyOn, test } from "bun:test"
import {
  buildHintText,
  decideUncommittedHint,
  isWorkingTreeDirty,
  probeUncommittedGitStatus,
  UNCOMMITTED_HINT_PROMPT,
} from "../../src/session/uncommitted-hint"

const base = {
  enabled: true,
  outcome: "completed",
  agentID: "main",
  hasDirectory: true,
  isGitRepo: true,
  dirty: true,
  turnSource: "user",
}

describe("uncommitted-hint", () => {
  test("injects for a dirty explicit user turn", () => {
    expect(decideUncommittedHint(base)).toEqual({ action: "inject", reason: "dirty" })
  })

  test("skips when disabled", () => {
    expect(decideUncommittedHint({ ...base, enabled: false }).action).toBe("skip")
  })

  test("skips non-user sources, non-main agents, and bad outcomes", () => {
    expect(decideUncommittedHint({ ...base, turnSource: "hook" }).action).toBe("skip")
    expect(decideUncommittedHint({ ...base, turnSource: "spawn" }).action).toBe("skip")
    expect(decideUncommittedHint({ ...base, turnSource: undefined }).action).toBe("skip")
    expect(decideUncommittedHint({ ...base, agentID: "build" }).action).toBe("skip")
    expect(decideUncommittedHint({ ...base, outcome: "error" }).action).toBe("skip")
  })

  test("skips a clean or non-repo workspace", () => {
    expect(decideUncommittedHint({ ...base, dirty: false }).action).toBe("skip")
    expect(decideUncommittedHint({ ...base, isGitRepo: false }).action).toBe("skip")
  })

  test("builds the hint body with the porcelain status", () => {
    expect(buildHintText(" M src/a.ts\n?? b.txt")).toBe(
      `${UNCOMMITTED_HINT_PROMPT}\n\nCurrent git status --porcelain:\n M src/a.ts\n?? b.txt`,
    )
    expect(isWorkingTreeDirty(" M src/a.ts")).toBe(true)
    expect(isWorkingTreeDirty("")).toBe(false)
  })
})

const child = (exited: Promise<number>, stdout: ReadableStream<Uint8Array>, kill = () => {}) => ({
  exited,
  stdout,
  kill,
})

describe("probeUncommittedGitStatus", () => {
  test("missing git executable returns a skip and does not throw", async () => {
    const result = await probeUncommittedGitStatus({
      cwd: process.cwd(),
      spawn: () => {
        throw Object.assign(new Error("Executable not found in $PATH: git"), { code: "ENOENT" })
      },
    })
    expect(result).toEqual({ isRepo: false, status: "" })
  })

  test("timeout kills spawned children and clears the timer", async () => {
    const kills: number[] = []
    const clearSpy = spyOn(globalThis, "clearTimeout")
    const before = clearSpy.mock.calls.length
    try {
      const never = new Promise<number>(() => {})
      const hang = new ReadableStream<Uint8Array>({ start() {} })
      const result = await probeUncommittedGitStatus({
        cwd: process.cwd(),
        timeoutMs: 10,
        spawn: (cmd) =>
          cmd.includes("rev-parse")
            ? child(Promise.resolve(0), new Response("true\n").body!, () => kills.push(0))
            : child(never, hang, () => kills.push(1)),
      })
      expect(result).toEqual({ isRepo: false, status: "" })
      expect(kills).toEqual([0, 1])
      expect(clearSpy.mock.calls.length).toBeGreaterThan(before)
    } finally {
      clearSpy.mockRestore()
    }
  })

  test("normal path still reports the repository and status", async () => {
    const result = await probeUncommittedGitStatus({
      cwd: process.cwd(),
      spawn: (cmd) =>
        cmd.includes("rev-parse")
          ? child(Promise.resolve(0), new Response("true\n").body!)
          : child(Promise.resolve(0), new Response(" M src/a.ts\n").body!),
    })
    expect(result.isRepo).toBe(true)
    expect(isWorkingTreeDirty(result.status)).toBe(true)
    expect(
      decideUncommittedHint({ ...base, isGitRepo: result.isRepo, dirty: isWorkingTreeDirty(result.status) }).action,
    ).toBe("inject")
  })
})
