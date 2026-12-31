import { describe, expect, test } from "bun:test"
import {
  homeRelativeDirectory,
  isWorktreeDirectory,
  sessionDirectory,
  sessionHeaderLocation,
  sessionListLocation,
} from "../../src/util/session-location"

describe("session location labels", () => {
  test("strips the relative subpath suffix from a session directory", () => {
    expect(sessionDirectory({ directory: "/repo/packages/app", path: "packages/app" })).toBe("/repo")
    expect(sessionDirectory({ directory: "/repo/packages/app", path: "missing" })).toBe("/repo/packages/app")
    expect(sessionDirectory({ directory: "/repo", path: null })).toBe("/repo")
    expect(sessionDirectory({ directory: "" })).toBe("")
  })

  test("makes a directory home-relative when it is under home", () => {
    expect(homeRelativeDirectory("/home/user/project", "/home/user")).toBe("~/project")
    expect(homeRelativeDirectory("/home/user", "/home/user")).toBe("~")
    expect(homeRelativeDirectory("/srv/project", "/home/user")).toBe("/srv/project")
    expect(homeRelativeDirectory("/home/user2/project", "/home/user")).toBe("/home/user2/project")
    expect(homeRelativeDirectory("/home/user/project", undefined)).toBe("/home/user/project")
  })

  test("detects a worktree directory by path prefix only", () => {
    expect(isWorktreeDirectory("/work/build-worktrees/uxa", "/work")).toBe(true)
    expect(isWorktreeDirectory("/work", "/work")).toBe(false)
    expect(isWorktreeDirectory("/work-other/x", "/work")).toBe(false)
    expect(isWorktreeDirectory("/work/x", undefined)).toBe(false)
  })

  test("header shows the home-relative directory, branch only for the instance directory, and worktree signal", () => {
    expect(
      sessionHeaderLocation({
        directory: "/home/user/repo/packages/tui",
        home: "/home/user",
        instanceDirectory: "/home/user/repo/packages/tui",
        branch: "dev/0.1.9-uxa",
        worktree: "/home/user/repo",
      }),
    ).toBe("~/repo/packages/tui:dev/0.1.9-uxa [worktree]")

    expect(
      sessionHeaderLocation({
        directory: "/home/user/repo/build-worktrees/uxa",
        path: "sub",
        home: "/home/user",
        instanceDirectory: "/home/user/repo",
        branch: "dev/0.1.9-uxa",
        worktree: "/home/user/repo",
      }),
    ).toBe("~/repo/bui\u2026trees/uxa [worktree]")

    expect(
      sessionHeaderLocation({
        directory: "/home/user/a/very/long/path/to/our-session",
        home: "/home/user",
        instanceDirectory: "/home/user/a/very/long/path/to/our-session",
        branch: "main",
      }),
    ).toBe("~/a/very/l\u2026r-session:main")

    expect(sessionHeaderLocation({ directory: "" })).toBeUndefined()
  })

  test("list label shows the basename truncated to 20 characters and hides the main directory", () => {
    expect(sessionListLocation({ directory: "/home/user/repo", mainDirectory: "/home/user/repo" })).toBeUndefined()
    expect(
      sessionListLocation({
        directory: "/home/user/repo/build-worktrees/uxa",
        path: "sub",
        mainDirectory: "/home/user/repo",
        worktree: "/home/user/repo",
      }),
    ).toBe("uxa [worktree]")
    expect(
      sessionListLocation({ directory: "/home/user/abcdefghijklmnopqrstuvwxyz", mainDirectory: "/home/user/repo" }),
    ).toBe("abcdefghijklmnopqrs\u2026")
  })
})
