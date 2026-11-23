import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Parameters } from "../../src/tool/memory-add"
import { resolveAddScope } from "../../src/tool/memory-scope"

const base = {
  sessionID: "ses_current",
  projectKey: "project-current",
}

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
