// The tool -> permission mapping must keep the product's behavior: an "edit"
// deny hides every edit alias, a "read" deny hides every MCP resource reader,
// and any other tool answers for itself. The G2 release gate reads the same
// mapping, so a change here changes both.
import { describe, expect, test } from "bun:test"
import { Permission } from "../../src/permission"
import { toolPermission } from "../../src/permission/tool-permission"

describe("toolPermission", () => {
  test("maps the edit family to the edit permission", () => {
    expect(toolPermission("edit")).toBe("edit")
    expect(toolPermission("write")).toBe("edit")
    expect(toolPermission("apply_patch")).toBe("edit")
    expect(toolPermission("multiedit")).toBe("edit")
    expect(toolPermission("hashline_edit")).toBe("edit")
  })

  test("maps the MCP resource readers to the read permission", () => {
    expect(toolPermission("list_mcp_resources")).toBe("read")
    expect(toolPermission("list_mcp_resource_templates")).toBe("read")
    expect(toolPermission("read_mcp_resource")).toBe("read")
  })

  test("leaves every other tool to its own name", () => {
    expect(toolPermission("read")).toBe("read")
    expect(toolPermission("bash")).toBe("bash")
    expect(toolPermission("memory")).toBe("memory")
    expect(toolPermission("task")).toBe("task")
    expect(toolPermission("compress")).toBe("compress")
  })
})

describe("disabled with the shared mapping", () => {
  test("an edit deny hides every edit alias", () => {
    const ruleset = [{ permission: "edit", pattern: "*", action: "deny" as const }]
    const hidden = Permission.disabled(
      ["edit", "write", "apply_patch", "multiedit", "hashline_edit", "bash"],
      ruleset,
    )
    expect([...hidden].sort()).toEqual(["apply_patch", "edit", "hashline_edit", "multiedit", "write"])
  })

  test("a read deny hides every MCP resource reader", () => {
    const ruleset = [{ permission: "read", pattern: "*", action: "deny" as const }]
    const hidden = Permission.disabled(
      ["read", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource", "bash"],
      ruleset,
    )
    expect([...hidden].sort()).toEqual([
      "list_mcp_resource_templates",
      "list_mcp_resources",
      "read",
      "read_mcp_resource",
    ])
  })

  test("a deny-all hides every tool that answers for itself", () => {
    const ruleset = [{ permission: "*", pattern: "*", action: "deny" as const }]
    const hidden = Permission.disabled(["task", "compress", "multiedit"], ruleset)
    expect([...hidden].sort()).toEqual(["compress", "multiedit", "task"])
  })
})
