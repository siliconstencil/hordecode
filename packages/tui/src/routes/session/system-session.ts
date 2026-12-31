import { isSystemSpawnedAgent } from "@opencode-ai/core/session/visibility"

// Hordecode: the keys a read-only System session can be left with, as printed by the keymap.
export type SystemSessionKeys = { newSession?: string; sessionList?: string; palette?: string }

// Hordecode: the note shown in place of the composer in a runtime-spawned session. It names the
// real keys that leave the view, so the reader is never stuck in a session that takes no prompts.
export function systemSessionNote(agent: string | null | undefined, keys: SystemSessionKeys = {}): string | undefined {
  if (!isSystemSpawnedAgent(agent)) return undefined
  const kind = agent === "dream" ? "Auto dream" : agent === "distill" ? "Auto distill" : "Checkpoint writer"
  const ways = [
    keys.newSession ? `${keys.newSession} new session` : undefined,
    keys.sessionList ? `${keys.sessionList} sessions` : undefined,
    `${keys.palette ? `${keys.palette} or ` : ""}/ commands`,
  ].filter(Boolean)
  return `${kind} session: read-only. It is run by Hordecode's memory upkeep, so it takes no prompts here. Leave with ${ways.join(", ")}.`
}

// Hordecode: the toast shown when the sidebar toggle is used in a child session, where the sidebar
// is hidden by design (upstream routes/session/index.tsx sidebarVisible returns false with a parentID).
export function childSidebarToast(parentKey?: string): string {
  return `Sidebar is hidden in subagent sessions; return to the parent${parentKey ? ` with ${parentKey}` : ""}.`
}
