import { describe, expect, test } from "bun:test"
import { createHash } from "crypto"
import { Effect, Schema } from "effect"
import path from "path"
import { InstanceRef } from "../../src/effect/instance-ref"
import { Session } from "../../src/session/session"
import { Parameters } from "../../src/tool/memory-add"
import { currentProjectKey, currentProjectScope, resolveAddScope } from "../../src/tool/memory-scope"

const base = {
  sessionID: "ses_current",
  projectKey: "project-current",
}

const dirKey = (directory: string) =>
  "dir-" + createHash("sha256").update(path.resolve(directory)).digest("hex").slice(0, 12)

describe("current project key", () => {
  test("follows the session row, not the live instance", async () => {
    const sessions = {
      get: () => Effect.succeed({ projectID: "global", directory: "/scratch/row-dir" } as never),
    } as unknown as Session.Interface
    const key = await Effect.runPromise(
      currentProjectKey("ses_row" as never, sessions).pipe(
        Effect.provideService(InstanceRef, {
          directory: "/scratch/live-dir",
          worktree: "/scratch/live-dir",
          project: { id: "global", directory: "/scratch/live-dir", worktree: "/scratch/live-dir" },
        } as never),
      ),
    )
    expect(key).toBe(dirKey("/scratch/row-dir"))
    expect(key).not.toBe(dirKey("/scratch/live-dir"))
  })

  test("returns the session project row both the key and the session filter need", async () => {
    const sessions = {
      get: () => Effect.succeed({ projectID: "global", directory: "/scratch/row-dir" } as never),
    } as unknown as Session.Interface
    const scope = await Effect.runPromise(currentProjectScope("ses_row" as never, sessions))
    expect(String(scope.projectID)).toBe("global")
    expect(scope.directory).toBe("/scratch/row-dir")
    expect(scope.key).toBe(dirKey("/scratch/row-dir"))
  })

  test("uses the row project id for a git session", async () => {
    const sessions = {
      get: () => Effect.succeed({ projectID: "git-project-id", directory: "/scratch/repo" } as never),
    } as unknown as Session.Interface
    const key = await Effect.runPromise(
      currentProjectKey("ses_row" as never, sessions).pipe(
        Effect.provideService(InstanceRef, {
          directory: "/scratch/live-dir",
          worktree: "/scratch/live-dir",
          project: { id: "global", directory: "/scratch/live-dir", worktree: "/scratch/live-dir" },
        } as never),
      ),
    )
    expect(key).toBe("git-project-id")
  })
})

describe("memory_add scope defaults", () => {
  test("no scope writes to the current project", () => {
    expect(resolveAddScope({ ...base })).toEqual({ scope: "projects", scope_id: "project-current" })
  })

  test("scope=projects with the current key is accepted", () => {
    expect(resolveAddScope({ ...base, scope: "projects", scope_id: "project-current" })).toEqual({
      scope: "projects",
      scope_id: "project-current",
    })
  })

  test("scope=projects rejects another project's key and names the current one", () => {
    expect(() => resolveAddScope({ ...base, scope: "projects", scope_id: "other-project" })).toThrow(
      /project-current/,
    )
  })

  test("scope=sessions defaults to the current session", () => {
    expect(resolveAddScope({ ...base, scope: "sessions" })).toEqual({
      scope: "sessions",
      scope_id: "ses_current",
    })
  })

  test("scope=sessions accepts the current session and its parents", () => {
    const sessionIDs = ["ses_current", "ses_parent", "ses_root"]
    expect(resolveAddScope({ ...base, scope: "sessions", scope_id: "ses_parent", sessionIDs })).toEqual({
      scope: "sessions",
      scope_id: "ses_parent",
    })
  })

  test("scope=sessions rejects an unrelated session id", () => {
    expect(() =>
      resolveAddScope({ ...base, scope: "sessions", scope_id: "ses_other", sessionIDs: ["ses_current", "ses_parent"] }),
    ).toThrow(/parent chain/)
  })

  test("global ignores a guessed scope id", () => {
    expect(resolveAddScope({ ...base, scope: "global", scope_id: "decision" })).toEqual({ scope: "global" })
  })

  test("rejected scopes fail the parameter schema", () => {
    for (const scope of ["free", "decision", "another-project", "cc"]) {
      expect(() => Schema.decodeUnknownSync(Parameters)({ scope, type: "free", body: "x" })).toThrow()
    }
  })
})
