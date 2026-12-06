// A loop fire is one model turn. `cron loop` called during that turn marks the
// prompt as re-armed; an omission means the model decided to stop. Kept here so
// the decision is testable without a live scheduler.
export function beginLoopTurn(armed: Set<string>, prompt: string) {
  armed.delete(prompt)
}

export function markLoopArmed(armed: Set<string>, prompt: string) {
  armed.add(prompt)
}

export function shouldEndLoop(armed: Set<string>, task: { kind?: string; prompt: string; shell?: string }) {
  if (task.kind !== "loop" || task.shell) {
    armed.delete(task.prompt)
    return false
  }
  return !armed.delete(task.prompt)
}

export * as CronLoop from "./cron-loop"
