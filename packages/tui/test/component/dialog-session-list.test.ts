import { describe, expect, test } from "bun:test"
import {
  briefSessionView,
  createDialogSessionListQuery,
  loadDialogSessionList,
  orderBriefSessionList,
  toggleSessionListBrief,
} from "../../src/component/dialog-session-list"
import { Locale } from "../../src/util/locale"

describe("dialog session list", () => {
  test("requests root sessions for the default browse list", () => {
    expect(createDialogSessionListQuery({ filter: { path: "packages/tui" } })).toEqual({
      roots: true,
      limit: 100,
      path: "packages/tui",
    })
  })

  test("requests root sessions for search results", () => {
    expect(createDialogSessionListQuery({ search: " deploy ", filter: { scope: "project" } })).toEqual({
      roots: true,
      limit: 30,
      search: "deploy",
      scope: "project",
    })
  })

  test("keeps the cache usable while the root request is pending", async () => {
    let resolve!: (result: { data: string[] }) => void
    const pending = loadDialogSessionList<string>({
      filter: {},
      list: () => new Promise((done) => (resolve = done)),
    })

    expect(await Promise.race([pending, Promise.resolve("pending")])).toBe("pending")
    resolve({ data: ["root"] })
    expect(await pending).toEqual(["root"])
  })

  test("falls back when the root request returns an error response", async () => {
    expect(await loadDialogSessionList({ filter: {}, list: async () => ({}) })).toBeUndefined()
  })

  test("falls back when the root request rejects", async () => {
    expect(
      await loadDialogSessionList({
        filter: {},
        list: () => Promise.reject(new Error("offline")),
      }),
    ).toBeUndefined()
  })
})

// Brief view port: MiMo dialog-session-list.tsx:150-203.
describe("dialog session list brief mode", () => {
  test("defaults to the rich list and toggles to brief and back", () => {
    expect(toggleSessionListBrief(false)).toBe(true)
    expect(toggleSessionListBrief(true)).toBe(false)
  })

  test("builds a time-only footer with a status dot for a working session", () => {
    const now = Date.now()
    const view = briefSessionView({ title: "deploy", updated: now, today: new Date().toDateString(), working: true })

    expect(view.title).toBe("deploy")
    expect(view.category).toBe("Today")
    expect(view.footer).toBe(Locale.time(now))
    expect(view.statusDot).toBe(true)
  })

  test("puts non-today sessions under their day and marks idle sessions without a dot", () => {
    const updated = new Date("2024-02-03T09:30:00Z").getTime()
    const view = briefSessionView({ title: "old", updated, today: new Date("2024-02-04T00:00:00Z").toDateString() })

    expect(view.category).toBe(new Date(updated).toDateString())
    expect(view.statusDot).toBe(false)
  })

  test("badges child and system sessions in brief mode", () => {
    const updated = Date.now()
    const today = new Date().toDateString()

    expect(briefSessionView({ title: "child", parentID: "cur", currentID: "cur", updated, today }).title).toBe(
      "↳ child",
    )
    expect(briefSessionView({ title: "Auto Dream", system: true, updated, today }).title).toBe("[auto] Auto Dream")
  })

  test("orders brief sessions by day then creation", () => {
    const day1 = new Date("2024-01-01T12:00:00Z").getTime()
    const day2 = new Date("2024-01-02T12:00:00Z").getTime()
    const sessions = [
      { id: "a", time: { updated: day2, created: day1 } },
      { id: "b", time: { updated: day1, created: day2 } },
      { id: "c", time: { updated: day2, created: day2 + 1000 } },
    ]

    expect(orderBriefSessionList(sessions).map((x) => x.id)).toEqual(["c", "a", "b"])
  })
})
