import { describe, expect, it } from "bun:test"
import { mkdtempSync, symlinkSync } from "fs"
import path from "path"
import { importDirectoryConflict } from "@opencode-ai/core/session/import-scope"

describe("importDirectoryConflict", () => {
  it("reports a conflict when the stored directory differs", () => {
    expect(importDirectoryConflict("/work/B", "/work/A")).toBe(true)
  })

  it("allows the same directory", () => {
    expect(importDirectoryConflict("/work/A", "/work/A")).toBe(false)
  })

  it("allows a fresh id with no stored directory", () => {
    expect(importDirectoryConflict(undefined, "/work/A")).toBe(false)
  })

  it("treats a symlinked spelling of one directory as the same", () => {
    const root = mkdtempSync(path.join(process.env.TMPDIR ?? process.cwd(), "sx3b-link-"))
    const target = path.join(root, "real")
    const link = path.join(root, "link")
    require("fs").mkdirSync(target)
    symlinkSync(target, link)
    expect(importDirectoryConflict(target, link)).toBe(false)
  })
})
