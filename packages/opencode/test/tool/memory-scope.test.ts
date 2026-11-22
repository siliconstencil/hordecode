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

  test("scope=sessions defaults to the current session", () => {
    expect(resolveAddScope({ ...base, scope: "sessions" })).toEqual({
      scope: "sessions",
      scope_id: "ses_current",
    })
  })

  test("global ignores a guessed scope id", () => {
    expect(resolveAddScope({ ...base, scope: "global", scope_id: "decision" })).toEqual({ scope: "global" })
  })

  test("an explicit scope id wins", () => {
    expect(resolveAddScope({ ...base, scope: "projects", scope_id: "other-project" })).toEqual({
      scope: "projects",
      scope_id: "other-project",
    })
  })

  test("an unknown scope segment is rejected by the parameter schema", () => {
    for (const scope of ["free", "decision", "another-project"]) {
      expect(() => Schema.decodeUnknownSync(Parameters)({ scope, type: "free", body: "x" })).toThrow()
    }
  })
})
