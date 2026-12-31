import { describe, expect, test } from "bun:test"
import { keepOpenSessions } from "../../src/context/session-window"
import { sidebarDirectory } from "../../src/feature-plugins/sidebar/cwd"

const s = (id: string, parentID?: string) => ({ id, parentID, directory: "/w", title: id })

describe("list reloads keep open sessions", () => {
  test("an open session missing from the new window stays, with its parent chain", () => {
    const current = [s("ses_a"), s("ses_p"), s("ses_c", "ses_p"), s("ses_x")]
    const next = [s("ses_a")]
    const out = keepOpenSessions(next, current, (id) => id === "ses_c")
    expect(out.map((x) => x.id)).toEqual(["ses_a", "ses_c", "ses_p"])
  })
  test("closed sessions follow the new window", () => {
    expect(keepOpenSessions([s("ses_b")], [s("ses_a")], () => false).map((x) => x.id)).toEqual(["ses_b"])
  })
  test("the new row wins over the old one", () => {
    const out = keepOpenSessions([{ ...s("ses_a"), title: "new" }], [s("ses_a")], () => true)
    expect(out[0]!.title).toBe("new")
  })
})

describe("sidebar Directory never renders empty", () => {
  test("falls back to the instance directory while the session is missing", () => {
    expect(sidebarDirectory(undefined, "/home/u/Desktop/developer")).toBe("/home/u/Desktop/developer")
  })
  test("uses the session directory when present", () => {
    expect(sidebarDirectory({ directory: "/w/sub", path: "sub" }, "/x")).toBe("/w")
  })
})
