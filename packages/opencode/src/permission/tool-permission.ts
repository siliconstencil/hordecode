// The tool -> permission key mapping the product asks permission for. Upstream
// opencode 1.19.6 packages/opencode/src/permission/index.ts:205 lists the edit
// tools, and packages/core/src/permission/index.ts EDIT_TOOLS is the fork's
// reference; the fork adds multiedit and hashline_edit, and the MCP resource
// readers answer to "read". The product (`disabled()`) and the G2 release gate
// read this one mapping, so the gate cannot drift from the product.
const EDIT_TOOLS = ["edit", "write", "apply_patch", "multiedit", "hashline_edit"]
const READ_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]

export function toolPermission(tool: string) {
  if (EDIT_TOOLS.includes(tool)) return "edit"
  if (READ_TOOLS.includes(tool)) return "read"
  return tool
}
