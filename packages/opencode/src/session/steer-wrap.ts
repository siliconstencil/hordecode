import type { SessionV1 } from "@opencode-ai/core/v1/session"

// Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3772-3785:
// a user message that arrives after step 1 of a running turn is wrapped so the
// model treats it as an interjection while it finishes the current task.
export function wrapSteeredUserMessages(msgs: SessionV1.WithParts[], lastFinished: SessionV1.Info | undefined) {
  if (!lastFinished) return
  for (const m of msgs) {
    if (m.info.role !== "user" || m.info.id <= lastFinished.id) continue
    for (const p of m.parts) {
      if (p.type !== "text" || p.ignored || p.synthetic || !p.text.trim()) continue
      p.text = [
        "<system-reminder>",
        "The user sent the following message:",
        p.text,
        "",
        "Please address this message and continue with your tasks.",
        "</system-reminder>",
      ].join("\n")
    }
  }
}
