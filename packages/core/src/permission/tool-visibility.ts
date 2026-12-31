// Which tools a ruleset hides from a model. One rule for the app's tool list, the release gate and the
// supervisor's "can this agent write" check.
import { Wildcard } from "../util/wildcard"
import { EDIT_TOOLS } from "./edit-tools"

type Rule = { readonly permission: string; readonly pattern: string; readonly action: string }

const READ_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]

/** The permission a tool asks for: the edit family answers to "edit", the MCP resource readers to "read". */
export function toolPermission(tool: string) {
  if (EDIT_TOOLS.includes(tool)) return "edit"
  if (READ_TOOLS.includes(tool)) return "read"
  return tool
}

/** A rule of untrusted project config: it can tighten the user's own result, never loosen it. */
export const isFloor = (rule: object) => "floor" in rule && rule.floor === true

// A narrower deny after `* deny` adds nothing, so the tool stays hidden; only an ask or allow after it opens a part. The
// last rule alone showed the model a tool whose every call is refused (fixed the same way in opencode 2.4.2, #65899).
function deniesEverything(rules: readonly Rule[]) {
  const all = rules.findLastIndex((rule) => rule.pattern === "*" && rule.action === "deny")
  return all !== -1 && rules.slice(all + 1).every((rule) => rule.action === "deny")
}

export function disabled(tools: string[], ruleset: readonly Rule[]): Set<string> {
  // Upstream opencode permission/index.ts:205 lists edit, write, apply_patch; the fork edit tools are hidden by the
  // same "edit" deny (./edit-tools.ts).
  return new Set(
    tools.filter((tool) => {
      const permission = toolPermission(tool)
      const rules = ruleset.filter((rule) => Wildcard.match(permission, rule.permission))
      // A deny under the tool's own name hides it even when a later rule allows "edit" in general.
      const own = permission === tool ? [] : ruleset.filter((rule) => rule.permission === tool)
      return [rules.filter((rule) => !isFloor(rule)), rules.filter(isFloor), own].some(deniesEverything)
    }),
  )
}
