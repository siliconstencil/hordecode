// Experiment switch HORDECODE_AB_DELEGATION (default off). Only the lines that steer the model away from delegating
// independent read/research branches are rewritten; no general fan-out instruction is added.
// - session/prompt/deepseek.txt:57 "Do not use it for trivial single-file lookups or answers already in context."
//   (quoted in obs21 probes as the reason for 0/5 spawns); line 50 ("focused work") and line 58 (explore
//   preference) are kept: line 58 already favours delegation and line 50 does not block it.
// - tool/supervisor.txt:64 "Don't spawn for: trivial single-file lookups, ..." (quoted in obs21 probes).
// The same exclusion line exists in MiMo 0.1.12 packages/opencode/src/tool/actor.txt:56 ("Don't delegate at all
// for: trivial single-file lookups, ..."); opencode 1.19.6 tool/task.txt:5-10 lists "When NOT to use" cases.
export function delegationWordingEnabled(env: Record<string, string | undefined> = process.env) {
  const value = (env.HORDECODE_AB_DELEGATION ?? "").toLowerCase()
  return value === "1" || value === "true"
}

const SYSTEM_FROM =
  "Do not use it for trivial single-file lookups or answers already in context."
const SYSTEM_TO =
  "Independent read or research branches (separate files, modules or questions) can each go to their own subagent and run in parallel; skip it only for one lookup in a known file or an answer already in context."
const TOOL_FROM = "- **Don't spawn for**: trivial single-file lookups, answers already in your context, or decisions on partial outputs."
const TOOL_TO =
  "- **Don't spawn for**: one lookup in a file you already know, answers already in your context, or decisions on partial outputs. Independent read/research branches are a good fit."

export function withDelegationWording(text: string, env: Record<string, string | undefined> = process.env): string {
  if (!delegationWordingEnabled(env)) return text
  return text.replace(SYSTEM_FROM, SYSTEM_TO).replace(TOOL_FROM, TOOL_TO)
}
