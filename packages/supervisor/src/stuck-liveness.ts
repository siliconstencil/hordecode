// Liveness evidence for the stuck scan.
// Provenance: MiMo 0.1.12 packages/opencode/src/actor/schema.ts deriveLiveness reads only
// last_activity_time (part writes). A single long tool call or model call writes no part
// while it runs, so that signal alone flags a child inside a 12 minute bash. Hordecode adds
// in-flight evidence on top: a running tool call, a running model response, or a parent
// blocked in `supervisor wait` on live children, all owned by this process.

// A running tool call is live until its own deadline plus this grace; the deadline comes from the
// call itself (bash timeout, supervisor wait/run timeout_ms, webfetch timeout).
export const TOOL_DEADLINE_GRACE_MS = 60 * 1000
// Cap for a tool call that declares no deadline (question, MCP, others). Field: the only such call
// in flight at a flagged moment was a question at 305 s; 15 minutes is three scan windows, long enough
// for a person to answer and short enough that a hung call is flagged again.
export const INFLIGHT_TOOL_FALLBACK_MS = 15 * 60 * 1000
// Longest a model response without new parts may suppress a stuck verdict.
export const INFLIGHT_MODEL_MAX_MS = 11 * 60 * 1000

export interface StuckEvidence {
  // Row belongs to the registry instance running this scan (its process is alive by construction).
  readonly ownedByThisInstance: boolean
  // Tool call currently running in the session, if any.
  readonly tool?: { readonly name: string; readonly ageMs: number; readonly deadlineMs?: number }
  // Age of the running assistant response that has not completed, if any.
  readonly modelAgeMs?: number
  // Children of this session that are registered running and themselves live.
  readonly liveChildren: number
}

export function hasLiveWork(e: StuckEvidence): boolean {
  if (!e.ownedByThisInstance) return false
  if (e.tool && e.tool.ageMs <= (e.tool.deadlineMs !== undefined ? e.tool.deadlineMs + TOOL_DEADLINE_GRACE_MS : INFLIGHT_TOOL_FALLBACK_MS)) {
    // A parent blocked in supervisor wait is alive only while a child it waits on is alive.
    if (e.tool.name !== "supervisor" || e.liveChildren > 0) return true
  }
  if (e.modelAgeMs !== undefined && e.modelAgeMs <= INFLIGHT_MODEL_MAX_MS) return true
  return false
}
