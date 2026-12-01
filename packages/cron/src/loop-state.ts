import { Effect } from "effect"
import { join } from "path"
import { mkdir, readFile, rename, writeFile } from "fs/promises"

export type LoopState = {
  /** Owner session of the loop. Optional only for legacy prompt-keyed entries
   * read from disk before the composite key existed. */
  createdBySessionId?: string
  prompt: string
  startedAt: number
  lastScheduledFor: number
  agedOut?: boolean
  keepaliveStrikes: number
  shell?: string
  clampedDelaySeconds: number
}

// Keyed by (session, prompt). A loop prompt is only unique inside one session:
// two sessions may arm the same prompt, and sharing one state let the second
// arm inherit the first session's age/strikes (and delete its state).
const STATE = new Map<string, LoopState>()

const loopKey = (sessionId: string | undefined, prompt: string) => `${sessionId ?? ""}\u0000${prompt}`

const stateOf = (s: LoopState) => s.createdBySessionId || undefined

export const getLoopState = (
  sessionId: string | undefined,
  prompt: string,
  claimLegacy = true,
): LoopState | null => {
  const direct = STATE.get(loopKey(sessionId, prompt))
  if (direct) return direct
  const legacy = STATE.get(loopKey(undefined, prompt))
  if (!legacy) return null
  // Legacy state written before the composite key. Claim it for the first
  // session that asks so an upgrade does not orphan a live loop. armLoop
  // passes claimLegacy=false so a different session arming the same prompt
  // cannot inherit or delete another session's legacy state.
  if (!sessionId) return legacy
  if (!claimLegacy) return null
  const migrated = { ...legacy, createdBySessionId: sessionId }
  STATE.delete(loopKey(undefined, prompt))
  STATE.set(loopKey(sessionId, prompt), migrated)
  return migrated
}

export const setLoopState = (s: LoopState): void => {
  const k = loopKey(stateOf(s), s.prompt)
  if (!STATE.has(k) && STATE.size >= 500) {
    const oldest = STATE.keys().next().value as string | undefined
    if (oldest) STATE.delete(oldest)
  }
  STATE.set(k, s)
}

export const deleteLoopState = (sessionId: string | undefined, prompt: string): void => {
  STATE.delete(loopKey(sessionId, prompt))
  if (!sessionId) STATE.delete(loopKey(undefined, prompt))
}

export const listLoopStates = (): LoopState[] => [...STATE.values()]

export const clearAllLoopStates = (): void => {
  STATE.clear()
}

export const resetStrikes = (sessionId: string | undefined, prompt: string): void => {
  const s = getLoopState(sessionId, prompt)
  if (!s) return
  STATE.set(loopKey(sessionId, prompt), { ...s, keepaliveStrikes: 0 })
}

export const incrementStrikes = (sessionId: string | undefined, prompt: string): number => {
  const s = getLoopState(sessionId, prompt)
  if (!s) return 0
  const next = { ...s, keepaliveStrikes: s.keepaliveStrikes + 1 }
  STATE.set(loopKey(sessionId, prompt), next)
  return next.keepaliveStrikes
}

export const getStrikes = (sessionId: string | undefined, prompt: string): number =>
  getLoopState(sessionId, prompt)?.keepaliveStrikes ?? 0

// --- durable bridge for loop keepalive state ---
// Loops are session-scoped tasks (kind: loop) plus this auxiliary map.
// Without persistence, a restored loop task has no LoopState and the tick
// immediately deletes it as orphaned. Persisting the map lets restarts
// continue the cadence instead of dropping.
export const getLoopStateFilePath = (dir?: string) =>
  join(dir ?? process.cwd(), ".hordecode", "session_loop_state.json")

const isValidLoopState = (s: unknown): s is LoopState => {
  if (!s || typeof s !== "object") return false
  const r = s as Record<string, unknown>
  if (r.createdBySessionId !== undefined && typeof r.createdBySessionId !== "string") return false
  if (typeof r.prompt !== "string") return false
  if (typeof r.startedAt !== "number") return false
  if (typeof r.lastScheduledFor !== "number") return false
  if (typeof r.keepaliveStrikes !== "number") return false
  if (typeof r.clampedDelaySeconds !== "number") return false
  return true
}

export const readLoopStates = (dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const raw = await readFile(getLoopStateFilePath(dir), "utf-8").catch(() => null)
      if (raw === null) return [] as LoopState[]
      const parsed = JSON.parse(raw) as { states?: unknown[] }
      const states = Array.isArray(parsed.states) ? parsed.states : []
      return states.filter((s): s is LoopState => isValidLoopState(s))
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => [] as LoopState[]))

export const writeLoopStates = (states: LoopState[], dir?: string) =>
  Effect.tryPromise({
    try: async () => {
      const valid = states.filter((s) => isValidLoopState(s))
      const path = getLoopStateFilePath(dir)
      await mkdir(join(path, ".."), { recursive: true })
      const tmp = `${path}.tmp.${process.pid}`
      await writeFile(tmp, JSON.stringify({ states: valid }, null, 2))
      await rename(tmp, path)
    },
    catch: (e) => new Error(`writeLoopStates: ${e}`),
  })

export const hydrateLoopState = (dir?: string) =>
  Effect.gen(function* () {
    const persisted = yield* readLoopStates(dir)
    for (const s of persisted) setLoopState(s)
  })

export const persistLoopState = (dir?: string) =>
  Effect.gen(function* () {
    const states = [...STATE.values()]
    yield* writeLoopStates(states, dir)
  })

export const syncLoopStateFromFile = (dir?: string) =>
  Effect.gen(function* () {
    const persisted = yield* readLoopStates(dir)
    const after = new Map(persisted.map((s) => [loopKey(s.createdBySessionId, s.prompt), s]))
    for (const k of [...STATE.keys()]) if (!after.has(k)) STATE.delete(k)
    for (const [k, s] of after) STATE.set(k, s)
  })
