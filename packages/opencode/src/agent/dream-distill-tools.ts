// MiMo 0.1.12 agent/agent.ts:384-392,423-431 allows bash for dream and
// distill: the raw trajectory in SQLite is their evidence source.
export const DREAM_DISTILL_TOOLS = ["read", "write", "edit", "glob", "grep", "memory", "bash"] as const
