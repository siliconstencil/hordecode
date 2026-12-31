// Tools that answer to the "edit" permission. Upstream opencode 1.19.6
// packages/opencode/src/permission/index.ts:205 lists edit, write and
// apply_patch; the fork adds multiedit, hashline_edit and
// notebook_edit. Both the core
// permission helper and the product tool-to-permission mapping read this list.

export const EDIT_TOOLS: readonly string[] = [
  "edit",
  "write",
  "apply_patch",
  "multiedit",
  "hashline_edit",
  "notebook_edit",
]
