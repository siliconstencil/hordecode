import { describe, expect, test } from "bun:test"
import os from "os"
import { shouldUseFff } from "../../src/filesystem/search"

describe("fff layer gate", () => {
  test("uses ripgrep for a non-git location", () => {
    expect(
      shouldUseFff({ vcs: undefined, directory: "/work/project", disabled: false, available: true }),
    ).toBe(false)
  })

  test("uses fff for a git location", () => {
    expect(
      shouldUseFff({ vcs: { type: "git" }, directory: "/work/project", disabled: false, available: true }),
    ).toBe(true)
  })

  test("honours OPENCODE_DISABLE_FFF", () => {
    expect(
      shouldUseFff({ vcs: { type: "git" }, directory: "/work/project", disabled: true, available: true }),
    ).toBe(false)
  })

  test("does not use fff when the native module is unavailable", () => {
    expect(
      shouldUseFff({ vcs: { type: "git" }, directory: "/work/project", disabled: false, available: false }),
    ).toBe(false)
  })

  test("does not use fff in the home directory", () => {
    expect(
      shouldUseFff({ vcs: { type: "git" }, directory: os.homedir(), disabled: false, available: true }),
    ).toBe(false)
  })
})
