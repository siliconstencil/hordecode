import { describe, expect, test } from "bun:test"
import path from "path"
import { Permission } from "../../src/permission"
import { permissionPaths } from "../../src/project/instance-context"

const dir = path.join(path.sep, "home", "user", "notes")
const plain = { directory: dir, worktree: "/", project: {} } as never
const git = { directory: path.join(dir, "sub"), worktree: dir, project: {} } as never
const stopped = (rules: Record<string, "allow" | "deny" | "ask">, file: string, ctx: never) =>
  permissionPaths(path.join(dir, file), ctx).some(
    (item) => Permission.evaluate("edit", item, Permission.fromConfig({ edit: rules })).action === "deny",
  )

describe("permissionPaths", () => {
  test("a folder rule holds in a project without git", () => {
    expect(stopped({ "*": "allow", "secret/**": "deny" }, "secret/x.txt", plain)).toBe(true)
    expect(stopped({ "*": "allow", "secret/**": "deny" }, "open/x.txt", plain)).toBe(false)
  })

  test("a rule that held before still holds", () => {
    expect(stopped({ "*": "allow", "**/secret/**": "deny" }, "secret/x.txt", plain)).toBe(true)
  })

  test("with git the path from the repository root is the only form", () => {
    expect(permissionPaths(path.join(dir, "sub", "a.txt"), git)).toEqual([path.join("sub", "a.txt")])
  })

  test("a file outside the folder keeps the path from the root", () => {
    expect(permissionPaths(path.join(path.sep, "etc", "hosts"), plain)).toEqual([path.join("etc", "hosts")])
  })
})
