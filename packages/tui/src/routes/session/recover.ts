// Hordecode-own: continue a turn cut off because the Hordecode process stopped.
// MiMo's /recover (first in 0.1.16) is tied to its later in-parent actor orchestrator and is not ported (supervisor area
// references only MiMo 0.1.11/0.1.12). On restart the server marks such a turn MessageAbortedError
// "interrupted (process exited)"; a user's own Esc stop reads "Aborted" and is not offered.

export const RECOVER_TEXT =
  "The previous turn was interrupted because Hordecode stopped (process exited). Check what was already done (files, " +
  "task board, the last tool results) and continue my last request from where it stopped. Do not redo finished steps."

type MessageLike = { role: string; error?: { name?: string; data?: { message?: unknown } } }

/** True when the last message is an assistant turn cut off by a process exit. */
export function interruptedByExit(messages: readonly MessageLike[]): boolean {
  const last = messages.at(-1)
  if (!last || last.role !== "assistant") return false
  if (last.error?.name !== "MessageAbortedError") return false
  // "interrupted (process exited)": marked on restart (kill, crash); "interrupted (Hordecode stopped)": the shutdown
  // path (terminal closed, /exit), opencode session/stop-reason.ts.
  const text = String(last.error.data?.message ?? "")
  return text.includes("process exited") || text.includes("Hordecode stopped")
}

type PartLike = { type: string; tool?: string; state?: { status?: string; input?: Record<string, unknown> } }

/**
 * The continue prompt. The cut-off bash call kept running after the process was killed and appended its
 * output, then the agent re-ran it and duplicated the work; so the prompt names the cut-off tool calls and asks to verify
 * their effect before repeating them.
 */
export function recoverText(parts: readonly PartLike[]): string {
  const cut = parts
    .filter((p) => p.type === "tool" && p.state?.status !== "completed")
    .map((p) => {
      const input = p.state?.input ?? {}
      const detail = String(input.command ?? input.filePath ?? input.description ?? "").replace(/\s+/g, " ").slice(0, 200)
      return `${p.tool}${detail ? `: ${detail}` : ""}`
    })
  if (cut.length === 0) return RECOVER_TEXT
  return (
    RECOVER_TEXT +
    ` These tool calls were cut off; they may still be running or may already have taken effect: ${cut.join("; ")}. Verify their effect (for example` +
    " read the file, check the output or running processes) before running any of them again."
  )
}
