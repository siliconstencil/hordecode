// The edit-tool list is shared by the core permission helper and the product
// tool-to-permission mapping. A new edit alias is added in one place; this test
// makes an accidental divergence a failure.

import { describe, expect, test } from "bun:test"
import { EDIT_TOOLS } from "../src/permission/edit-tools"

describe("edit tool list", () => {
  test("pins the tools that answer to the edit permission", () => {
    expect([...EDIT_TOOLS]).toEqual(["edit", "write", "apply_patch", "multiedit", "hashline_edit", "notebook_edit"])
  })
})
