// Hordecode-own: the agent did not know whether peer messaging was on and searched the code
// for it; the target of a `session ask` denied that it had given anything, because the ask note is display-only.
// The session status block tells the agent its live state once, then only what changed, as a <system-reminder> on
// the next user message (the same path as the mode-switch reminder in reminders.ts). No turn is started for it.
// Pattern: SkillCatalog's announced-vs-current diff (skill-catalog.ts); no opencode or MiMo equivalent.
import type { SessionV1 } from "@opencode-ai/core/v1/session"

export const STATUS_KEY = "session-status"
const REPLY_HEAD = 400

export interface AskNote {
  readonly id: string
  readonly from: string
  readonly question: string
  readonly reply: string
  readonly state: string
}

export interface Status {
  /** Short hash per behaviour config key; only changes are reported, never values (they can hold secrets). */
  readonly behaviour?: Readonly<Record<string, string>>
  readonly agent?: string
  /** This session's own id and its parent (subagents only). */
  readonly self?: { readonly id: string; readonly parent?: string }
  readonly peer: boolean
  readonly neverAsk: boolean
  readonly jobs: readonly string[]
  readonly depth: number
  readonly breadth: number
  readonly embedding: boolean
  readonly spend?: { readonly tree?: number; readonly daily?: number }
  readonly experimental: readonly string[]
  /** Configured MCP servers whose tools are missing because they are not connected, with the reason. Absent when none. */
  readonly mcpDown?: readonly string[]
}

export interface Announced {
  readonly status: Status
  readonly asks: readonly string[]
  readonly records?: readonly string[]
}

/** A project rule or decision record written or edited after this session started (by another session or a curator). */
export interface NewRecord {
  /** File and content hash (recordID): an edited record is announced again, a rewritten one with the same text is not. */
  readonly id: string
  readonly kind: string
  readonly text: string
}

function line(status: Status, key: keyof Status) {
  if (key === "mcpDown")
    return status.mcpDown?.length
      ? `- MCP servers not connected (their tools are missing now; tell the user if the task needs one): ${status.mcpDown.join(", ")}`
      : "- MCP servers: the ones reported as not connected are back or were removed."
  if (key === "agent") {
    const self = status.self
      ? status.self.parent
        ? ` Your session id: ${status.self.id}; you are a subagent of session ${status.self.parent} (report this id when asked who you are).`
        : ` Your session id: ${status.self.id} (top-level session).`
      : ""
    return `- you are running as agent/mode: ${status.agent ?? "unknown"} (Tab switches primary modes; a later change arrives here).${self}`
  }
  if (key === "peer")
    return status.peer
      ? "- peer messaging (peer-db/1): ON. peer_list/peer_send reach other live Hordecode instances."
      : "- peer messaging (peer-db/1): OFF (config peer.enabled; a config change applies from the next turn without a restart, and this status line reports it). Other instances cannot message this session. `session ask` still answers a side question from a frozen copy of a session's history."
  if (key === "neverAsk")
    return status.neverAsk
      ? "- question auto-skip: ON (questions are not shown to the user). Permission prompts still need the user."
      : "- question auto-skip: OFF (the question tool reaches the user)."
  if (key === "depth" || key === "breadth")
    return `- subagent limits: nesting depth ${status.depth}, at most ${status.breadth} subagents running at once per session tree; subagents can spawn their own subagents with the supervisor tool down to that depth (config subagent_depth, supervisor.max_subagents).`
  if (key === "embedding")
    return status.embedding
      ? "- memory semantic search (embeddings): ON."
      : "- memory semantic search (embeddings): OFF (memory search is keyword/FTS; config memory.embedding)."
  if (key === "spend") {
    const cap = status.spend ?? {}
    if (cap.tree === undefined && cap.daily === undefined)
      return "- spend cap: none set (config limits.max_cost_usd, limits.daily_max_cost_usd)."
    return `- spend cap: ${cap.tree !== undefined ? `$${cap.tree} per session tree` : "no per-tree cap"}, ${cap.daily !== undefined ? `$${cap.daily} per day` : "no daily cap"} (config limits.max_cost_usd, limits.daily_max_cost_usd).`
  }
  if (key === "experimental")
    return status.experimental.length
      ? `- experimental config keys set: ${status.experimental.join(", ")}`
      : "- experimental config keys set: none"
  return status.jobs.length
    ? `- background jobs running: ${status.jobs.join("; ")}`
    : "- background jobs running: none"
}

const KEYS: (keyof Status)[] = ["agent", "peer", "neverAsk", "jobs", "depth", "embedding", "spend", "experimental", "mcpDown"]
// breadth renders on the same line as depth; a breadth-only change is folded into it below.

function same(a: Status, b: Status, key: keyof Status) {
  return JSON.stringify(a[key]) === JSON.stringify(b[key])
}

function askLine(note: AskNote) {
  const reply = note.reply.length > REPLY_HEAD ? `${note.reply.slice(0, REPLY_HEAD)}...` : note.reply
  return `- session ${note.from} asked a frozen copy of this session: "${note.question.slice(0, 200)}" (${note.state})${reply ? `; the copy replied: ${reply}` : ""}`
}

const RECORDS_PER_TURN = 5

export function recordID(kind: string, name: string, text: string) {
  return `${kind}/${name}#${Bun.hash(text).toString(36)}`
}

/** The oldest records that are new to this session, a few per turn, so a burst arrives over the next turns in full. */
export function selectRecords<T extends { readonly id: string; readonly modified: number }>(
  found: readonly T[],
  input: { since: number; announced: readonly string[] },
): T[] {
  return found
    .filter((r) => r.modified > input.since && !input.announced.includes(r.id))
    .toSorted((a, b) => a.modified - b.modified)
    .slice(0, RECORDS_PER_TURN)
}

/** Text to inject, or undefined when nothing changed since the last announcement. */
function hasBehaviourChange(input: { current: Status; announced?: Announced }) {
  const before = input.announced?.status.behaviour
  const now = input.current.behaviour
  if (!before || !now) return false
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].some((k) => before[k] !== now[k])
}

export function render(input: {
  current: Status
  announced?: Announced
  asks: readonly AskNote[]
  records?: readonly NewRecord[]
}): string | undefined {
  const fresh = input.asks.filter((a) => !input.announced?.asks.includes(a.id))
  const freshRecords = (input.records ?? []).filter((r) => !input.announced?.records?.includes(r.id))
  const lines = input.announced
    ? KEYS.filter(
        (k) =>
          !same(input.current, input.announced!.status, k) ||
          (k === "agent" && !same(input.current, input.announced!.status, "self")) ||
          (k === "depth" && !same(input.current, input.announced!.status, "breadth")),
      ).map((k) => line(input.current, k))
    : KEYS.filter((k) => k !== "mcpDown" || input.current.mcpDown?.length).map((k) => line(input.current, k))
  if (lines.length === 0 && fresh.length === 0 && freshRecords.length === 0 && !hasBehaviourChange(input)) return undefined
  const head = input.announced
    ? "Session status changed:"
    : "Session status (authoritative; changes arrive as later reminders, so do not search code or config for these). A feature not listed here has unknown state: say so and check, do not guess. For what a Hordecode feature is or how to turn it on, load the `hordecode` skill (reference/features.md) before searching the project."
  const recordLine = (r: NewRecord) =>
    `- project ${r.kind} saved or changed after this session started (follow it as it reads now): ${r.text.replace(/\s+/g, " ").slice(0, 300)}`
  const before = input.announced?.status.behaviour
  const now = input.current.behaviour
  const changedKeys =
    before && now
      ? [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((k) => before[k] !== now[k]).sort()
      : []
  const behaviourLine = changedKeys.length
    ? [`- config changed since the last status: ${changedKeys.join(", ")} (new values apply from this turn; read the config if you need them).`]
    : []
  const body = [...lines, ...behaviourLine, ...fresh.map(askLine), ...freshRecords.map(recordLine)]
  return ["<system-reminder>", head, ...body, "</system-reminder>"].join("\n")
}

/** Last announcement recorded in the transcript (newest synthetic status part). */
export function lastAnnounced(messages: readonly SessionV1.WithParts[]): Announced | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i].parts
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]
      if (part.type !== "text" || !part.synthetic || part.ignored) continue
      const meta = part.metadata?.[STATUS_KEY] as Announced | undefined
      if (meta && typeof meta === "object" && "status" in meta) return meta
    }
  }
  return undefined
}

export * as StatusReminder from "./status-reminder"
