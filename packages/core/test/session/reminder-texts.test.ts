import { describe, expect, test } from "bun:test"
import {
  documentSkillReminder,
  OUTPUT_LENGTH_REMINDER,
  STRUCTURED_OUTPUT_REPAIR_REMINDER,
  loopStreakReminder,
} from "../../src/session/prompt/reminder-texts"

describe("reminder-texts", () => {
  test("output-length text is the MiMo v0.1.16 prompt.ts:4458-4465 block", () => {
    expect(OUTPUT_LENGTH_REMINDER).toContain("hit the model output token limit before completing")
    expect(OUTPUT_LENGTH_REMINDER).toContain("Continue the same task from the exact point where it stopped.")
    expect(OUTPUT_LENGTH_REMINDER.startsWith("<system-reminder>\n")).toBe(true)
    expect(OUTPUT_LENGTH_REMINDER.endsWith("\n</system-reminder>")).toBe(true)
  })

  test("structured-output text is the MiMo prompt.ts:4710-4718 block", () => {
    expect(STRUCTURED_OUTPUT_REPAIR_REMINDER).toContain("MUST call the StructuredOutput tool now")
    expect(STRUCTURED_OUTPUT_REPAIR_REMINDER.startsWith("<system-reminder>\n")).toBe(true)
  })

  test("loop-streak text interpolates the threshold", () => {
    expect(loopStreakReminder(3)).toContain("Your last 3 steps have been identical")
    expect(loopStreakReminder(4)).toContain("Your last 4 steps have been identical")
  })

  test("document-skill text appends the entries verbatim", () => {
    expect(documentSkillReminder("- pdf: /x/SKILL.md")).toContain("- pdf: /x/SKILL.md")
    expect(documentSkillReminder("- pdf: /x/SKILL.md").startsWith("<system-reminder>\n")).toBe(true)
  })
})
