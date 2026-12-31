import { describe, expect, it } from "bun:test"
import {
  TEXT_NGRAM_MAX_RECOVERY,
  TEXT_NGRAM_RECOVERY_REMIND,
  TEXT_NGRAM_RECOVERY_REPLAN,
} from "@opencode-ai/core/session/prompt/text-ngram-detection"
import { ngramRecoveryText } from "../../src/session/text-ngram-recovery"

describe("ngramRecoveryText", () => {
  it("reminds on the first recovery attempt", () => {
    expect(ngramRecoveryText(0)).toBe(TEXT_NGRAM_RECOVERY_REMIND)
  })

  it("replans on the second recovery attempt", () => {
    expect(ngramRecoveryText(1)).toBe(TEXT_NGRAM_RECOVERY_REPLAN)
  })

  it("terminates once the recovery budget is exhausted", () => {
    expect(ngramRecoveryText(TEXT_NGRAM_MAX_RECOVERY)).toBeUndefined()
  })
})
