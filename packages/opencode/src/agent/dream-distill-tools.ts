// G2X: one code-owned list. agent.ts builds the dream and distill permission
// rulesets from it, and script/system-agent-tooluse.ts reads the same list, so
// the release gate cannot drift from the product contract.
export const DREAM_DISTILL_TOOLS = ["read", "write", "edit", "glob", "grep", "memory", "bash"] as const
