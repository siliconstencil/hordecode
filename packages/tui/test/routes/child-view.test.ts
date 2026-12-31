import { describe, expect, test } from "bun:test"
import { isChildSessionView } from "../../src/routes/session/child-view"

const child = { id: "ses_c1", parentID: "ses_p" }
const rows = [
  { supervisor_id: "sup_c1", session_id: "ses_c1" },
  { supervisor_id: "sup_in", session_id: "ses_p" },
]

describe("child session view", () => {
  test("opened from a session row (no agentID) is a child view", () => {
    expect(isChildSessionView(child, undefined, rows)).toBe(true)
  })
  test("opened from the sidebar with its own supervisor row is the same child view", () => {
    expect(isChildSessionView(child, "sup_c1", rows)).toBe(true)
  })
  test("an agent slice of another session is not", () => {
    expect(isChildSessionView(child, "sup_in", rows)).toBe(false)
    expect(isChildSessionView(child, "sup_unknown", rows)).toBe(false)
  })
  test("a root is never a child view", () => {
    expect(isChildSessionView({ id: "ses_p" }, undefined, rows)).toBe(false)
  })
})
