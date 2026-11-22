import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { importConflict } from "../../../src/cli/cmd/import-guard"
import { SessionID } from "../../../src/session/schema"

const row = (directory: string, parentID?: string) => ({
  directory,
  parentID: parentID ? SessionID.make(parentID) : undefined,
})

const getter = (rows: Record<string, { directory: string; parentID?: string }>) => (id: SessionID) =>
  Effect.succeed(rows[String(id)] ? (row(rows[String(id)]!.directory, rows[String(id)]!.parentID) as never) : undefined)

const check = (existing: { directory: string; parentID?: string } | undefined, directory: string, rows = {}) =>
  Effect.runPromise(importConflict(existing as never, directory, getter(rows)))

describe("importConflict", () => {
  it("refuses when the id exists in another directory", async () => {
    expect(await check({ directory: "/work/B" }, "/work/A")).toBe(true)
  })

  it("allows the same directory", async () => {
    expect(await check({ directory: "/work/A" }, "/work/A")).toBe(false)
  })

  it("allows an existing child whose root ancestor is this directory", async () => {
    const rows = { ses_root: { directory: "/work/A" } }
    expect(await check({ directory: "/work/A/sub", parentID: "ses_root" }, "/work/A", rows)).toBe(false)
  })

  it("allows a fresh id", async () => {
    expect(await check(undefined, "/work/A")).toBe(false)
  })
})
