import { SYSTEM_SPAWNED_AGENT_TYPES } from "../agent/config"

// Memory teaching design.
export const SUBAGENT_DURABLE_LINE =
  "You are a subagent. Search `memory` when prior work matters; do not write durable memory. End with a `Durable:` line listing facts, decisions and paths the parent should record (or `Durable: none`)."

export const SUBAGENT_MEMORY_WRITE_IDS: ReadonlySet<string> = new Set([
  "memory_add",
  "memory_update",
  "memory_forget",
  "memory_status",
  "memory_dump",
  "memory_gc",
  "memory_session",
])

type MemoryAgent = { name: string; mode?: string }

type PartLike = {
  type?: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  tool?: string
  state?: { status?: string }
}

type MessageLike = {
  info: { id: string; role: string; parentID?: string }
  parts: readonly PartLike[]
}

const PRIOR_WORK_RE = [
  /\bprevious\b/,
  /\bearlier\b/,
  /\blast time\b/,
  /\bcontinue from\b/,
  /\bcontinue where\b/,
  /\bpick up\b/,
  /\bas before\b/,
  /\blike before\b/,
  /\byesterday\b/,
  /\bremember\b/,
  /\bwe discussed\b/,
  /\bwe did\b/,
  /\bprior work\b/,
]
// Turkish cues need a letter-aware leading boundary: a bare substring test matched
// "dun" inside "redundant" and "dunya". Suffixes stay allowed (Turkish is agglutinative).
const PRIOR_WORK_TR =
  /(?<![\p{L}\p{N}])(?:ge\u00e7en|gecen|\u00f6nceki|onceki|d\u00fcn(?!ya)|dun(?!ya)|hat\u0131rla|hatirla|kald\u0131\u011f\u0131m\u0131z|kaldigimiz|devam et)/u
// Durable-statement cues. The English phrases after "bundan sonra" were added from real use where a user
// stated project rules once ("ground rules", "for the whole project", "I say them once", "later sessions",
// "team decision") and no write cue fired; each is a multi-word phrase so ordinary sentences do not match.
export const DURABLE_RE =
  /\b(?:from now on|always|never|remember|bundan sonra|ground rules?|for the (?:whole|entire) project|(?:say|said|state|tell you) (?:it|this|that|them|these) (?:only )?once(?! more| again)|later sessions?|future sessions?|team decision|the team decided)\b|(?<![\p{L}\p{N}])(?:her zaman|asla|unutma)/u

const PRIOR_REMINDER = "Prior work: search memory before acting; do not ask the user what memory may record."
const WRITE_REMINDER = "Durable change: record the fact or decision with memory_add, unless transient."
const RETURN_REMINDER = "Subagent returned: record any durable fact from its result with memory_add once."
const CUE_ORDER = [PRIOR_REMINDER, WRITE_REMINDER, RETURN_REMINDER]

// Wrap the coalesced cues the way every other ephemeral reminder is wrapped.
export function renderMemoryReminder(cues: readonly string[]): string {
  return ["<system-reminder>", ...CUE_ORDER.filter((cue) => cues.includes(cue)), "</system-reminder>"].join("\n")
}

// Sticky union for one user turn: once a cue fired it stays on every later step of the
// loop, so the injected text only grows (at most three changes per turn) and the cached
// prompt prefix is not broken by a part that appears on one step and vanishes on the next.
export function mergeMemoryCues(prev: readonly string[] | undefined, next: readonly string[]): string[] {
  const all = new Set([...(prev ?? []), ...next])
  return CUE_ORDER.filter((cue) => all.has(cue))
}

export function memoryToolAllowed(agent: MemoryAgent, id: string): boolean {
  if (agent.mode !== "subagent") return true
  if (SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name)) return true
  return !SUBAGENT_MEMORY_WRITE_IDS.has(id)
}

export function subagentVisibleMemoryDeletes(agent: MemoryAgent): string[] {
  if (agent.mode !== "subagent" || SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name)) return []
  return [...SUBAGENT_MEMORY_WRITE_IDS]
}

export function subagentMemoryNote(agent: MemoryAgent): string | undefined {
  if (agent.mode !== "subagent" || SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name)) return undefined
  return SUBAGENT_DURABLE_LINE
}

function realText(message: MessageLike): string {
  return message.parts
    .flatMap((part) =>
      part.type === "text" && part.synthetic !== true && part.ignored !== true && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n")
}

function hasRealContent(message: MessageLike): boolean {
  return message.parts.some(
    (part) => part.ignored !== true && (part.type !== "text" || (part.synthetic !== true && (part.text ?? "").trim())),
  )
}

function isNotification(part: PartLike): boolean {
  return (
    part.type === "text" &&
    part.synthetic === true &&
    part.ignored !== true &&
    typeof part.text === "string" &&
    part.text.includes("<supervisor-notification>")
  )
}

function isNotificationUser(message: MessageLike): boolean {
  return message.info.role === "user" && !hasRealContent(message) && message.parts.some(isNotification)
}

export function memoryTurnReminder(input: {
  messages: readonly MessageLike[]
  user: MessageLike
  writable: boolean
}): { text: string; cues: string[]; turnKey: string } | undefined {
  const selected = input.user
  if (selected.info.role === "user" && !hasRealContent(selected) && !isNotificationUser(selected)) return undefined
  const messages = input.messages
  const userIndex = messages.findIndex((message) => message === selected || message.info.id === selected.info.id)

  const owning = (() => {
    if (selected.info.role === "user") {
      if (hasRealContent(selected)) return selected
      const prior = messages
        .slice(0, userIndex >= 0 ? userIndex : undefined)
        .findLast((message) => message.info.role === "user" && hasRealContent(message))
      return prior ?? selected
    }
    const parent = messages.find((message) => message.info.role === "user" && message.info.id === selected.info.parentID)
    if (parent) return parent
    const prior = messages
      .slice(0, userIndex >= 0 ? userIndex : undefined)
      .findLast((message) => message.info.role === "user" && hasRealContent(message))
    return prior ?? selected
  })()

  const owningIndex = messages.findIndex((message) => message === owning || message.info.id === owning.info.id)
  const start = owningIndex >= 0 ? owningIndex : 0
  const end = messages.findIndex(
    (message, index) => index > start && message.info.role === "user" && hasRealContent(message),
  )
  const turnMessages = messages.slice(start, end >= 0 ? end : messages.length)
  const toolParts = turnMessages.flatMap((message) =>
    message.info.role === "assistant"
      ? message.parts.filter((part) => part.type === "tool" && part.state?.status === "completed")
      : [],
  )
  const memoryToolRan = toolParts.some((part) => part.tool === "memory_add" || part.tool === "memory_update")
  const editToolRan = toolParts.some(
    (part) => part.tool === "edit" || part.tool === "write" || part.tool === "apply_patch",
  )
  const returned = turnMessages.some((message) => message.parts.some(isNotification))
  const text = realText(owning).toLowerCase()
  const priorCue = PRIOR_WORK_RE.some((pattern) => pattern.test(text)) || PRIOR_WORK_TR.test(text)
  const durablePhrase = DURABLE_RE.test(text)

  const cues: string[] = []
  if (priorCue) cues.push(PRIOR_REMINDER)
  if (input.writable && !memoryToolRan && (editToolRan || durablePhrase)) cues.push(WRITE_REMINDER)
  if (input.writable && !memoryToolRan && returned) cues.push(RETURN_REMINDER)
  if (cues.length === 0) return undefined
  return { text: renderMemoryReminder(cues), cues, turnKey: owning.info.id }
}
