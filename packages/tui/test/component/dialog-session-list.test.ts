import { describe, expect, test } from "bun:test"
import {
  createDialogSessionListQuery,
  listableSession,
  loadDialogSessionList,
} from "../../src/component/dialog-session-list"
import { supervisorRowsBySession } from "../../src/context/supervisor-rows"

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

describe("dialog session visibility", () => {
  test("hides a writer host child whose supervisor row lives under the parent key", () => {
    const rows = supervisorRowsBySession(
      {
        parent: [
          {
            session_id: "ses_writer",
            supervisor_id: "checkpoint-writer-1",
            mode: "subagent",
            agent: "checkpoint-writer",
          },
        ],
      },
    )("ses_writer")
    expect(listableSession({ id: "ses_writer", parentID: "ses_parent" }, "ses_parent", rows)).toBe(false)
  })

  test("shows a peer child stored under its own key", () => {
    const rows = supervisorRowsBySession(
      {
        parent: [{ session_id: "ses_peer", supervisor_id: "ses_peer", mode: "peer", agent: "general" }],
      },
    )("ses_peer")
    expect(listableSession({ id: "ses_peer", parentID: "ses_parent" }, "ses_parent", rows)).toBe(true)
  })

  test("shows a root session even without supervisor rows", () => {
    expect(listableSession({ id: "ses_root" }, "ses_parent", undefined)).toBe(true)
  })

  test("excludes a child that does not belong to the current session", () => {
    expect(listableSession({ id: "ses_other", parentID: "ses_other_parent" }, "ses_parent", undefined)).toBe(false)
  })
})

describe("system session rows", () => {
  test("names the curator kind", async () => {
    const { systemSessionTitle } = await import("../../src/component/dialog-session-list")
    expect(systemSessionTitle({ title: "Auto Dream", agent: "dream" })).toBe("Auto Dream")
    expect(systemSessionTitle({ title: "skills pass", agent: "distill" })).toBe("Auto distill: skills pass")
    expect(systemSessionTitle({ title: "", agent: "dream" })).toBe("Auto dream")
  })
})

// System rows offered pin and rename although the view is read-only.
describe("system row actions", () => {
  test("pin, rename and delete are disabled on System rows only", async () => {
    const { systemRowActionDisabled } = await import("../../src/component/dialog-session-list")
    expect(systemRowActionDisabled("session.pin.toggle", true)).toBe(true)
    expect(systemRowActionDisabled("session.rename", true)).toBe(true)
    expect(systemRowActionDisabled("session.delete", true)).toBe(false)
    expect(systemRowActionDisabled("session.delete", false)).toBe(false)
    expect(systemRowActionDisabled("session.pin.toggle", false)).toBe(false)
  })
})

// F1: a System session was filed under its date group when it was already in the loaded list
// (a manual pass created during this TUI run) and under System otherwise.
describe("system session grouping", () => {
  const row = (id: string, agent?: string, updated = 1, parentID?: string) => ({
    id,
    agent,
    parentID,
    time: { updated },
  })

  test("a loaded curator root goes to System even when the System fetch missed it", async () => {
    const { splitSystemSessions } = await import("../../src/component/dialog-session-list")
    const loaded = [row("user", "build", 3), row("manual", "dream", 5)]
    const out = splitSystemSessions(loaded, [])
    expect(out.conversations.map((x) => x.id)).toEqual(["user"])
    expect(out.system.map((x) => x.id)).toEqual(["manual"])
  })

  test("a fetched System session that is also loaded is listed once, under System only", async () => {
    const { splitSystemSessions } = await import("../../src/component/dialog-session-list")
    const auto = row("auto", "distill", 4)
    const out = splitSystemSessions([row("user", "build", 3), auto], [auto, row("old", "dream", 1)])
    expect(out.conversations.map((x) => x.id)).toEqual(["user"])
    expect(out.system.map((x) => x.id)).toEqual(["auto", "old"])
  })

  test("a curator child session stays a conversation row", async () => {
    const { splitSystemSessions } = await import("../../src/component/dialog-session-list")
    const out = splitSystemSessions([row("child", "dream", 2, "user")], [])
    expect(out.conversations.map((x) => x.id)).toEqual(["child"])
    expect(out.system).toEqual([])
  })
})
