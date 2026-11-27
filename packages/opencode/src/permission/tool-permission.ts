// The tool -> permission key mapping the product asks permission for. The edit
// family is the shared list in packages/core/src/permission/edit-tools.ts; the
// MCP resource readers answer to "read". The product (`disabled()`) and the
// release gate read this one mapping, so the gate cannot drift from the product.
import { EDIT_TOOLS } from "@opencode-ai/core/permission/edit-tools"

const READ_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]

export function toolPermission(tool: string) {
  if (EDIT_TOOLS.includes(tool)) return "edit"
  if (READ_TOOLS.includes(tool)) return "read"
  return tool
}
