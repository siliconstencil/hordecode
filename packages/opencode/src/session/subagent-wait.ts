export const SUBAGENT_WAIT_TIMEOUT_MS = 600_000

// FORK_DELTA: MiMo v0.1.16 actor/waiter.ts:51-52; supervisor tool names and
// status fields from packages/opencode/src/tool/supervisor.ts.
export const WAIT_TIMEOUT_HINT =
  "This wait timed out; this does not mean the supervisor stopped. Do not blindly repeat waits. Use supervisor status to check status, turnCount, and lastTurnTime, but activity alone is not proof of progress. Inspect available tool results and concrete outputs; if evidence is insufficient, use supervisor send to request concrete progress, partial results, and a focused wrap-up. If necessary, use supervisor cancel, then supervisor status to confirm execution has exited. Do not infer failure from elapsed time alone."

export type SubagentWaitAction = "inject" | "none"

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4809-4912 (waitForSubagents)
export function subagentWaitAction(input: {
  mainAgent: boolean
  activeIds: readonly string[]
  startedAt: number
  now: number
  alreadyInjected: boolean
  timeoutMs?: number
}): SubagentWaitAction {
  if (!input.mainAgent || input.activeIds.length === 0 || input.alreadyInjected) return "none"
  return input.now - input.startedAt >= (input.timeoutMs ?? SUBAGENT_WAIT_TIMEOUT_MS) ? "inject" : "none"
}

export function subagentWaitReminder(activeIds: readonly string[]): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4906-4912
  return [
    "<system-reminder>",
    `Automatic subagent wait timed out. Still-active supervisor IDs: ${activeIds.join(", ")}.`,
    WAIT_TIMEOUT_HINT,
    "</system-reminder>",
  ].join("\n")
}

export * as SubagentWait from "./subagent-wait"
