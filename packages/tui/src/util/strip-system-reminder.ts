export const SYSTEM_REMINDER_RE = /<[^>]*system-reminder[^>]*>[\s\S]*?<\/[^>]*system-reminder\s*>/gi

export function stripSystemReminderBlocks(text: string): string {
  return text.replace(SYSTEM_REMINDER_RE, "").trim()
}

/** Hordecode-own: only synthetic parts carry injected reminders; quoted tags in an answer stay visible. */
export function displayText(part: { text: string; synthetic?: boolean }): string {
  return part.synthetic ? stripSystemReminderBlocks(part.text) : part.text
}
