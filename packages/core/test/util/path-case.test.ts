import { afterEach, describe, expect, test } from "bun:test"
import { PathCase } from "../../src/util/path-case"
import { assertMemoryWriteAllowed, isMemoryPath, memoryLockKey } from "../../src/tool/memory-path-guard"
import type { ProjectID } from "@opencode-ai/project/schema"
import type { SessionID } from "../../src/session/schema"

afterEach(() => {
  PathCase.seam.platform = undefined
})

describe("PathCase", () => {
  test("folds on Windows and macOS, not on Linux", () => {
    for (const platform of ["win32", "darwin"] as const) {
      PathCase.seam.platform = platform
      expect(PathCase.equal("/Users/A/Proj", "/users/a/proj")).toBe(true)
      expect(PathCase.within("/Users/A", "/users/a/proj/x")).toBe(true)
      expect(PathCase.within("/Users/A", "/users/ab")).toBe(false)
      expect(PathCase.below("/Users/A/", "/users/a/Proj/X")).toBe("Proj/X")
    }
    PathCase.seam.platform = "linux"
    expect(PathCase.equal("/Users/A/Proj", "/users/a/proj")).toBe(false)
    expect(PathCase.within("/Users/A", "/users/a/proj")).toBe(false)
    expect(PathCase.within("/Users/A", "/Users/A/proj")).toBe(true)
    expect(PathCase.within("/", "/x")).toBe(true)
  })
})

describe("memory path guard case handling", () => {
  const root = "/data/Hordecode/memory"
  const base = {
    agentName: "build",
    memoryRoot: root,
    projectID: "prj" as ProjectID,
    sessionID: "ses_A" as SessionID,
  }
  const reserved = `${root.toLowerCase()}/sessions/ses_A/tasks/T1/x.md`

  test("a different-case spelling of a reserved path is refused on macOS", () => {
    PathCase.seam.platform = "darwin"
    expect(() => assertMemoryWriteAllowed({ ...base, target: reserved })).toThrow("reserved")
    expect(isMemoryPath(reserved, root)).toBe(true)
    expect(memoryLockKey(`${root}/a.md`)).toBe(memoryLockKey(`${root.toUpperCase()}/A.MD`))
  })

  test("the bound task may still write its own folder in another case on macOS", () => {
    PathCase.seam.platform = "darwin"
    expect(() =>
      assertMemoryWriteAllowed({ ...base, taskId: "T1", target: `${root}/SESSIONS/ses_a/tasks/t1/notes.md` }),
    ).not.toThrow()
  })

  test("Linux keeps the comparison case-sensitive", () => {
    PathCase.seam.platform = "linux"
    expect(() => assertMemoryWriteAllowed({ ...base, target: reserved })).not.toThrow()
    expect(isMemoryPath(reserved, root)).toBe(false)
  })
})
