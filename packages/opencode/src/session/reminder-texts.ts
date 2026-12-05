// Teaching-reminder text with no existing core copy, ported from MiMo Code v0.1.16.
// Unicode arrows and dashes are rendered ASCII (-- and ->) for the on-disk ASCII rule.
// FORK_DELTA: MiMo v0.1.16 packages/cli/src/session/prompt.ts

export function skillContentReminder(name: string, content: string): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:1588
  return `<system-reminder>\n<skill_content name="${name}">\n${content}\n</skill_content>\n</system-reminder>`
}

export function multiSkillReminder(mentioned: string[], loadedHint: string, overflowHint: string): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:1613-1628 (arrows/dashes rendered ASCII)
  return [
    "<system-reminder>",
    `The user has explicitly referenced multiple skills in this message: ${mentioned.join(", ")}.`,
    `${loadedHint} ${overflowHint}`,
    "",
    "Before starting work, complete an orchestration plan:",
    "1. Read the SKILL.md of every referenced skill FIRST, then plan (never plan from skill descriptions alone -- the full SKILL.md may contain constraints that invalidate an imagined workflow)",
    "2. Classify the composition relationship: pipeline (A's output -> B's input) / parallel (each handles a separate part) / constraint overlay (one does the work, the other provides rules or standards)",
    "3. If pipeline: define the interface contract for intermediate artifacts -- format and file path",
    "4. If two skills give instructions on the same dimension (output format / style / process), explicitly declare a conflict resolution rule: which skill takes precedence on which dimension",
    "5. Output a concise workflow (phase -> skill used -> artifact), then execute according to it",
    "",
    "Keep planning proportional to task complexity: for simple combinations, two or three sentences suffice.",
    "</system-reminder>",
  ].join("\n")
}

export function planStillActiveReminder(plan: string): string {
  // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:1662
  return `<system-reminder>Plan mode is still active (read-only; only writable file: ${plan}). Do NOT implement. End your turn with the question tool or plan_exit.</system-reminder>`
}

export * as ReminderTexts from "./reminder-texts"
