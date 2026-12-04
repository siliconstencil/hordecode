import {
  detectTextLoop,
  RECOVERY_PROMPT_MILD,
  RECOVERY_PROMPT_STRONG,
  TEXT_LOOP_MAX_RECOVERY,
  TEXT_LOOP_TRIGGER_COUNT,
} from "@opencode-ai/core/session/prompt/text-loop-recovery"

export type TextLoopReminder = { stop: true } | { stop: false; text?: string }

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:6290-6352 + session/prompt/text-loop-recovery.ts
export function textLoopReminder(buffer: readonly string[], attempts: number): TextLoopReminder {
  if (!detectTextLoop([...buffer], TEXT_LOOP_TRIGGER_COUNT)) return { stop: false }
  if (attempts >= TEXT_LOOP_MAX_RECOVERY) return { stop: true }
  return { stop: false, text: attempts === 0 ? RECOVERY_PROMPT_MILD : RECOVERY_PROMPT_STRONG }
}

export * as TextLoop from "./text-loop"
