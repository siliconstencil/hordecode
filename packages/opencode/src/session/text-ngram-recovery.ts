// MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3218-3254 (REMIND -> REPLAN escalation).
import {
  TEXT_NGRAM_MAX_RECOVERY,
  TEXT_NGRAM_RECOVERY_REMIND,
  TEXT_NGRAM_RECOVERY_REPLAN,
} from "@opencode-ai/core/session/prompt/text-ngram-detection"

export function ngramRecoveryText(attempt: number): string | undefined {
  if (attempt >= TEXT_NGRAM_MAX_RECOVERY) return undefined
  return attempt === 0 ? TEXT_NGRAM_RECOVERY_REMIND : TEXT_NGRAM_RECOVERY_REPLAN
}
