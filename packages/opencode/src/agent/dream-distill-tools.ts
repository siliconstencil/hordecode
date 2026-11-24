// DBD: bash is not in the set. It cannot be path-scoped, and the memory tree
// and session artifacts are reachable through the scope-guarded file tools.
export const DREAM_DISTILL_TOOLS = ["read", "write", "edit", "glob", "grep", "memory"] as const
