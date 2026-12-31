import { createSignal } from "solid-js"

// The advisor's runtime on/off for this server process (FORK_ONLY, server session/advisor/runtime.ts).
// The toggle never writes config: turning the advisor on here leaves the next terminal off. Config
// `experimental.advisor.enabled: true` is the opt-in for every session. The footer label and the dialog
// both read `advisorActive`, so they always agree with what the server runs.

export type AdvisorConfigView = { enabled?: boolean; model?: string; fallback?: string }

type AdvisorClient = {
  advisor: {
    get: () => Promise<{ data?: { override?: boolean } }>
    set: (input: {
      hordecodeAdvisorSet: { enabled: boolean }
    }) => Promise<{ data?: { override?: boolean }; error?: unknown }>
  }
}

const [override, setOverride] = createSignal<boolean | undefined>(undefined)

export function advisorEnabled(cfg: AdvisorConfigView | undefined, runtime = override()): boolean {
  return (runtime ?? cfg?.enabled) === true
}

export function advisorActive(cfg: AdvisorConfigView | undefined, runtime = override()): boolean {
  return advisorEnabled(cfg, runtime) && !!cfg?.model?.trim()
}

// Reads the server's toggle, for `horde attach` to a server that already has one set.
export async function loadAdvisorState(client: AdvisorClient) {
  const res = await client.advisor.get().catch(() => undefined)
  setOverride(res?.data?.override)
}

// Returns an error message, or undefined when the server took the change.
export async function setAdvisorEnabled(client: AdvisorClient, enabled: boolean): Promise<string | undefined> {
  try {
    const res = await client.advisor.set({ hordecodeAdvisorSet: { enabled } })
    if (res.error) return JSON.stringify(res.error)
    setOverride(res.data?.override)
    return undefined
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

// What the server stored on the latest review of this session (session/prompt.ts, `metadata.advisor`):
// which step served, whether it was a backup, and the models skipped for the session with their reason.
export type AdvisorReview = {
  backup: boolean
  served?: string
  skipped: { model: string; reason: string }[]
}

type PartLike = { type?: string; metadata?: Record<string, unknown> }
type MessageLike = { id: string; time?: { created?: number } }

// Pure: the most recent advisor review among a session's messages, or undefined when there is none.
// `messages` may come from several agents; they are ordered by creation time. A failed review (no step served)
// keeps the skipped list but reports no backup, so a failure never lights the backup label.
export function latestAdvisorReview(
  messages: MessageLike[],
  parts: Record<string, PartLike[] | undefined>,
): AdvisorReview | undefined {
  const ordered = [...messages].sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
  for (let i = ordered.length - 1; i >= 0; i--) {
    const list = parts[ordered[i].id] ?? []
    for (let j = list.length - 1; j >= 0; j--) {
      const meta = list[j].metadata?.advisor as
        | { backup?: unknown; served?: unknown; skipped?: unknown; failed?: unknown }
        | undefined
      if (!meta || typeof meta !== "object") continue
      const skipped = (Array.isArray(meta.skipped) ? meta.skipped : []).flatMap((item) => {
        const row = item as { model?: unknown; reason?: unknown }
        return typeof row?.model === "string" && typeof row.reason === "string"
          ? [{ model: row.model, reason: row.reason }]
          : []
      })
      return {
        backup: meta.backup === true && typeof meta.failed !== "string",
        served: typeof meta.served === "string" ? meta.served : undefined,
        skipped,
      }
    }
  }
  return undefined
}
