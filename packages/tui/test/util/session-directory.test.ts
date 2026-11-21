import { describe, expect, test } from "bun:test"
import { latestRootSessionID, sessionListQuery } from "../../src/util/session-directory"

describe("session directory list", () => {
  test("scopes the query to the instance directory and never to a project-wide scope", () => {
    expect(sessionListQuery({ worktree: "/repo", directory: "/repo" })).toEqual({})
    expect(sessionListQuery({ worktree: "/repo", directory: "/repo/sub" })).toEqual({ path: "sub" })
    expect(sessionListQuery({ worktree: "/repo", directory: "/repo/sub" })).not.toHaveProperty("scope")
  })

  test("continue picks the newest root session from the directory-scoped list", () => {
    const sessions = [
      { id: "ses_a", time: { updated: 1 } },
      { id: "ses_b", parentID: "ses_a", time: { updated: 3 } },
      { id: "ses_c", time: { updated: 2 } },
    ]

    expect(latestRootSessionID(sessions)).toBe("ses_c")
  })

  test("continue skips system-spawned roots such as dream and distill", () => {
    const sessions = [
      { id: "ses_user", agent: "build", time: { updated: 1 } },
      { id: "ses_dream", agent: "dream", time: { updated: 9 } },
      { id: "ses_distill", agent: "distill", time: { updated: 8 } },
      { id: "ses_writer", agent: "checkpoint-writer", time: { updated: 10 } },
    ]

    expect(latestRootSessionID(sessions)).toBe("ses_user")
  })
})
