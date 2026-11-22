import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { removeInDirectory, sessionInDirectory } from "../../src/session/session-scope"
import { SessionID } from "../../src/session/schema"

const scope = (directory: string, parentID?: string) =>
  ({ directory, parentID: parentID ? SessionID.make(parentID) : undefined }) as never

const getter = (rows: Record<string, { directory: string; parentID?: string }>) => (id: SessionID) =>
  Effect.succeed(
    rows[String(id)] ? (scope(rows[String(id)]!.directory, rows[String(id)]!.parentID) as never) : undefined,
  )

const check = (info: { directory: string; parentID?: string }, directory: string, rows = {}) =>
  Effect.runPromise(sessionInDirectory(info as never, directory, getter(rows)))

describe("sessionInDirectory", () => {
  it("accepts a session in the exact directory", async () => {
    expect(await check({ directory: "/work/A" }, "/work/A")).toBe(true)
  })

  it("accepts a child whose root ancestor is in the directory", async () => {
    const rows = { ses_root: { directory: "/work/A" } }
    expect(await check({ directory: "/work/A/sub", parentID: "ses_root" }, "/work/A", rows)).toBe(true)
  })

  it("rejects a session whose root ancestor is elsewhere", async () => {
    const rows = { ses_root: { directory: "/work/B" } }
    expect(await check({ directory: "/work/A/sub", parentID: "ses_root" }, "/work/A", rows)).toBe(false)
  })

  it("rejects a foreign root session", async () => {
    expect(await check({ directory: "/work/B" }, "/work/A")).toBe(false)
  })

  it("stops at 64 ancestors", async () => {
    const rows: Record<string, { directory: string; parentID?: string }> = {}
    for (let i = 0; i < 70; i++)
      rows[`ses_${i}`] = { directory: "/work/B", parentID: i === 69 ? undefined : `ses_${i + 1}` }
    expect(await check({ directory: "/work/B", parentID: "ses_0" }, "/work/A", rows)).toBe(false)
  })

  it("rejects when a parent row is missing", async () => {
    expect(await check({ directory: "/work/B", parentID: "ses_missing" }, "/work/A")).toBe(false)
  })
})

describe("removeInDirectory", () => {
  const svc = (rows: Record<string, { directory: string; parentID?: string }>, removed: string[]) =>
    ({
      get: (id: SessionID) =>
        Effect.succeed(
          rows[String(id)] ? (scope(rows[String(id)]!.directory, rows[String(id)]!.parentID) as never) : undefined,
        ),
      remove: (id: SessionID) => Effect.sync(() => void removed.push(String(id))).pipe(Effect.as(undefined as never)),
    }) as never

  it("removes a session in the exact directory", async () => {
    const removed: string[] = []
    const ok = await Effect.runPromise(
      removeInDirectory(svc({ ses_a: { directory: "/work/A" } }, removed), SessionID.make("ses_a"), "/work/A"),
    )
    expect(ok).toBe(true)
    expect(removed).toEqual(["ses_a"])
  })

  it("does not remove a session from another directory", async () => {
    const removed: string[] = []
    const ok = await Effect.runPromise(
      removeInDirectory(svc({ ses_a: { directory: "/work/B" } }, removed), SessionID.make("ses_a"), "/work/A"),
    )
    expect(ok).toBe(false)
    expect(removed).toEqual([])
  })

  it("does not remove a missing session", async () => {
    const removed: string[] = []
    const ok = await Effect.runPromise(removeInDirectory(svc({}, removed), SessionID.make("ses_x"), "/work/A"))
    expect(ok).toBe(false)
    expect(removed).toEqual([])
  })
})
