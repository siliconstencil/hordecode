export const UNCOMMITTED_HINT_PROMPT = [
  "There are uncommitted git changes in this session workspace.",
  "Before committing:",
  "1. Review the status below. If any paths should not be tracked (build output, secrets, local caches, editor state, env files), update .gitignore first.",
  "2. Stage the intended files and commit them with a descriptive commit message.",
  "3. If you intentionally left changes uncommitted, briefly say why.",
  "Do not commit secrets or files that belong in .gitignore.",
].join("\n")

export const UNCOMMITTED_HINT_GIT_TIMEOUT_MS = 2000

export type UncommittedHintDecisionInput = {
  enabled: boolean
  outcome: string
  agentID: string
  hasDirectory: boolean
  isGitRepo: boolean
  dirty: boolean
  turnSource?: string
}

export type UncommittedHintDecision =
  | { action: "inject"; reason: "dirty" }
  | { action: "skip"; reason: string }

// FORK_DELTA: MiMo v0.1.16 session/prompt/uncommitted-hint.ts:109-121
export function decideUncommittedHint(input: UncommittedHintDecisionInput): UncommittedHintDecision {
  if (!input.enabled) return { action: "skip", reason: "disabled" }
  if (input.outcome !== "completed") return { action: "skip", reason: "bad_outcome" }
  if (input.agentID !== "main") return { action: "skip", reason: "not_main" }
  if (input.turnSource !== "user") return { action: "skip", reason: "non_user_source" }
  if (!input.hasDirectory) return { action: "skip", reason: "no_directory" }
  if (!input.isGitRepo) return { action: "skip", reason: "not_repo" }
  if (!input.dirty) return { action: "skip", reason: "clean" }
  return { action: "inject", reason: "dirty" }
}

export function normalizePorcelain(statusOut: string | null | undefined): string {
  return (statusOut ?? "").replace(/\r\n/g, "\n").replace(/\s+$/, "")
}

export function isWorkingTreeDirty(statusOut: string | null | undefined): boolean {
  if (!statusOut || typeof statusOut !== "string") return false
  return statusOut.split(/\r?\n/).some((line) => line.trim().length > 0)
}

// FORK_DELTA: MiMo v0.1.16 session/prompt/uncommitted-hint.ts:348-352
export function buildHintText(statusOut: string): string {
  const status = normalizePorcelain(statusOut)
  if (!status) return UNCOMMITTED_HINT_PROMPT
  return `${UNCOMMITTED_HINT_PROMPT}\n\nCurrent git status --porcelain:\n${status}`
}

export * as UncommittedHint from "./uncommitted-hint"
