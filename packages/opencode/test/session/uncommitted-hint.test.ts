import { describe, expect, test } from "bun:test"
import {
  buildHintText,
  decideUncommittedHint,
  isWorkingTreeDirty,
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
