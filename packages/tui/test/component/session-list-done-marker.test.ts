import { describe, expect, test } from "bun:test"
import { listableSession, sessionGutterMarker } from "../../src/component/dialog-session-list"
import { hintsShown, sessionListHintShown, SESSION_LIST_HINT_MIN_WIDTH } from "../../src/component/prompt"

describe("session list gutter marker", () => {
  const sub = (status: string) => [{ mode: "subagent", status, agent: "general" }]
  test("busy and retry spin", () => {
    expect(sessionGutterMarker({ type: "busy" }, sub("completed"))).toBe("working")
    expect(sessionGutterMarker({ type: "retry" }, undefined)).toBe("working")
  })
  test("a finished subagent stays listed with the done marker", () => {
    const child = { id: "ses_child", parentID: "ses_root" }
    expect(listableSession(child, "ses_root", sub("completed"))).toBe(true)
    expect(sessionGutterMarker(undefined, sub("completed"))).toBe("done")
  })
  test("failed and cancelled children get their own marker; roots get none", () => {
    expect(sessionGutterMarker(undefined, sub("failed"))).toBe("failed")
    expect(sessionGutterMarker(undefined, sub("cancelled"))).toBe("cancelled")
    expect(sessionGutterMarker(undefined, [{ mode: "main", status: "completed" }])).toBeUndefined()
    expect(sessionGutterMarker(undefined, undefined)).toBeUndefined()
  })
})

describe("session list footer hint", () => {
  test("shown only with subagent children, a bound key and enough width", () => {
    expect(sessionListHintShown(SESSION_LIST_HINT_MIN_WIDTH, true, true)).toBe(true)
    expect(sessionListHintShown(SESSION_LIST_HINT_MIN_WIDTH, false, true)).toBe(false)
    expect(sessionListHintShown(SESSION_LIST_HINT_MIN_WIDTH, true, false)).toBe(false)
    expect(sessionListHintShown(SESSION_LIST_HINT_MIN_WIDTH - 1, true, true)).toBe(false)
  })
})

test("hints that do not fit beside the sidebar are left out, input hints first", () => {
  expect(hintsShown(160, true)).toEqual({ keys: true, input: true })
  expect(hintsShown(160 - 42, true)).toEqual({ keys: true, input: false })
  expect(hintsShown(129 - 42, true)).toEqual({ keys: false, input: false })
})

test("the welcome screen shows every hint on an 80 column terminal", () => {
  expect(hintsShown(80, false)).toEqual({ keys: true, input: true })
  expect(hintsShown(78, false)).toEqual({ keys: true, input: false })
  expect(hintsShown(39, false)).toEqual({ keys: false, input: false })
})
