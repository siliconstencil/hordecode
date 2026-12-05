// Shared teaching-reminder text ported from MiMo Code v0.1.16.
// The live opencode loop imports these instead of forking a third copy.
// FORK_DELTA: MiMo v0.1.16 packages/cli/src/session/prompt.ts

export function documentSkillReminder(entries: string): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:1538-1544 (em dash rendered as -- for ASCII)
  return [
    "<system-reminder>",
    "The user's message attaches office document file(s). The following built-in skill(s) may be relevant for producing, reading, or transforming these files. You are recommended to consult the SKILL.md when it fits the task -- prefer using these skills over ad-hoc approaches when applicable:",
    entries,
    "</system-reminder>",
  ].join("\n")
}

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4458-4465
export const OUTPUT_LENGTH_REMINDER = [
  "<system-reminder>",
  "The previous assistant response hit the model output token limit before completing.",
  "Continue the same task from the exact point where it stopped.",
  "Do not restart, recap, or repeat prior reasoning. Keep reasoning concise, prefer concrete tool calls or final output, and only stop when the user's task is complete or genuinely blocked.",
  "</system-reminder>",
].join("\n")

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4710-4718
export const STRUCTURED_OUTPUT_REPAIR_REMINDER = [
  "<system-reminder>",
  "Your previous response did not produce valid structured output via the StructuredOutput tool",
  "(it was plain text, empty, or only reasoning).",
  "You MUST call the StructuredOutput tool now, passing JSON that matches the requested schema.",
  "Do not reply with plain text and do not respond with only reasoning/thinking.",
  "</system-reminder>",
].join("\n")

export function loopStreakReminder(threshold: number): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:256-266
  return [
    "<system-reminder>",
    `Your last ${threshold} steps have been identical — you appear to be`,
    "repeating the same action without making progress. Stop and reconsider:",
    "the current approach is not working. Try a different strategy, use a",
    "different tool, or if you are blocked, explain the blocker to the user",
    "instead of repeating the same step again.",
    "</system-reminder>",
  ].join("\n")
}

export * as ReminderTexts from "./reminder-texts"
