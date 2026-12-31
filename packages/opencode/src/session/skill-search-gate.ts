// Gated skill search (default on since 0.1.9):
// no unconditional first-query search order; search only when no listed skill covers the task or the user asks,
// one search per turn. HORDECODE_SKILL_SEARCH_GATED=0 (or the earlier name HORDECODE_AB_SKILL_GATED=0) restores the
// MiMo 0.1.12 session/skill-search-reminder.ts first-query order.
// Kept in its own module so tool/skill-search.ts and session/reminders.ts share it without an import cycle.
export function skillSearchGated(env: Record<string, string | undefined> = process.env) {
  const value = (env.HORDECODE_SKILL_SEARCH_GATED ?? env.HORDECODE_AB_SKILL_GATED ?? "").toLowerCase()
  return value !== "0" && value !== "false"
}
