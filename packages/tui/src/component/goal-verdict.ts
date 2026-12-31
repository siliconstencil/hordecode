// The /goal verdict stored on the judged message (opencode session/prompt.ts goalJudge, `metadata.goalCheck`). The event
// that carries it live is gone after a restart.
export type StoredVerdict = { ok: boolean; impossible?: boolean; error?: boolean; reason: string; attempt: number }

export function storedVerdict(parts: readonly { type: string; metadata?: unknown }[]): StoredVerdict | undefined {
  for (const part of parts.toReversed()) {
    if (part.type !== "text") continue
    const value = (part.metadata as { goalCheck?: { verdict?: Partial<StoredVerdict> } } | undefined)?.goalCheck?.verdict
    if (!value || typeof value.ok !== "boolean" || typeof value.reason !== "string") continue
    return {
      ok: value.ok,
      impossible: value.impossible === true,
      error: value.error === true,
      reason: value.reason,
      attempt: typeof value.attempt === "number" ? value.attempt : 1,
    }
  }
  return undefined
}
