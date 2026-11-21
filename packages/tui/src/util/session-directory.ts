import path from "path"
import { classifySessionListing } from "@opencode-ai/core/session/visibility"

export type SessionListFilter = { path?: string }

export type SessionSummary = { id: string; parentID?: string; agent?: string; time: { updated: number } }

// SX1: the list is scoped to the instance directory and a user toggle cannot widen
// it. Follows mimocode-v0.1.11 packages/opencode/src/session/session.ts:868-871
// (exact directory); the upstream opencode 9209c04370 (#24849) path-prefix and
// `scope: "project"` widening is rejected for Hordecode.
export function sessionListQuery(input: { worktree?: string; directory?: string }): SessionListFilter {
  if (!input.worktree || !input.directory) return {}
  const relative = path.relative(path.resolve(input.worktree), path.resolve(input.directory)).replaceAll("\\", "/")
  return relative ? { path: relative } : {}
}

// SX1: `-c` continues the newest root session of the directory-scoped list, and
// never a runtime-spawned root (dream/distill) or a child (RV1 rules 5, 6).
export function latestRootSessionID(sessions: readonly SessionSummary[]) {
  return sessions
    .filter((session) => session.parentID === undefined && classifySessionListing(session).renderable)
    .toSorted((a, b) => b.time.updated - a.time.updated)[0]?.id
}
