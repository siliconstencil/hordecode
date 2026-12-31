// Advisor run: transcript rendering, note parsing, per-session state and the one-shot
// advisor LLM call. FORK_ONLY (Hordecode advisor). Call shape follows the judge pattern in
// packages/opencode/src/session/max-mode.ts (judge, lines 210-262). Phase 1 is notes-only:
// the advisor call has no tools. advise() never fails.
import { Cause, Duration, Effect } from "effect"
import * as Stream from "effect/Stream"
import type { LLMEvent, Usage } from "@opencode-ai/llm"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { LLM } from "../llm"
import { currentTurn } from "./facts"
import { EmissionGuard, type Note, type Severity } from "./emission-guard"
import type { TriggerState } from "./trigger"
import { newChainState, type ChainState } from "./chain"

export interface AdvisorConfig {
  enabled?: boolean
  model?: string
  // Optional backup model (a model or model-group value, resolved like `model`). The session's own model
  // always serves last.
  fallback?: string
  triggers?: {
    files_touched?: number
    tool_failures?: number
    same_error?: number
    context_percent?: number
    no_progress?: number
  }
  rearm?: boolean
  sensitivity?: "low" | "default" | "high"
  min_severity?: Severity
  max_notes?: number
  cooldown_steps?: number
}

export function isActive(cfg: AdvisorConfig | undefined): cfg is AdvisorConfig & { model: string } {
  return cfg?.enabled === true && typeof cfg.model === "string" && cfg.model.trim().length > 0
}

// Per-session state, least recently used evicted first (a read moves the session to the end).
const SESSION_LIMIT = 256
const sessions = new Map<string, { trigger: TriggerState; guard: EmissionGuard; turnID?: string; emitted: string[]; chain: ChainState }>()

export function stateFor(sessionID: string, maxNotes?: number) {
  const existing = sessions.get(sessionID)
  if (existing) {
    sessions.delete(sessionID)
    sessions.set(sessionID, existing)
    existing.guard.setMaxNotes(maxNotes)
    return existing
  }
  if (sessions.size >= SESSION_LIMIT) {
    const oldest = sessions.keys().next().value
    if (oldest !== undefined) sessions.delete(oldest)
  }
  const created: { trigger: TriggerState; guard: EmissionGuard; turnID?: string; emitted: string[]; chain: ChainState } = {
    trigger: { lastFiredStep: undefined, lastReasons: [] } as TriggerState,
    guard: new EmissionGuard({ maxNotes }),
    emitted: [],
    chain: newChainState(),
  }
  sessions.set(sessionID, created)
  return created
}

const EARLIER_NOTES_LIMIT = 8
const EARLIER_CHARS_LIMIT = 2000
const REQUEST_LIMIT = 2000
const ASSISTANT_LIMIT = 600
const ERROR_LIMIT = 300
const TRANSCRIPT_LIMIT = 12000
const OMITTED = "...(earlier steps omitted)\n"
const SEVERITIES: ReadonlySet<string> = new Set(["nit", "concern", "blocker"])
const NOTE_LIMIT = 400
export const ADVISOR_TIMEOUT = Duration.seconds(60)

function text(value: unknown) {
  return typeof value === "string" ? value : undefined
}

// Permission refusals from the user (RejectedError, CorrectedError) and from a rule (DeniedError).
// A timeout is not a refusal: nobody decided, so it stays an ordinary error.
const DENIALS = ["The user rejected permission", "The user has specified a rule which prevents"]

function isDenied(error: string) {
  return DENIALS.some((prefix) => error.startsWith(prefix))
}

// Transcript of the current turn: the user request, then assistant text and tool calls in
// order. Tool outputs and file contents are never rendered.
export function renderTranscript(messages: SessionV1.WithParts[]): string {
  const scope = currentTurn(messages)
  const lines: string[] = []
  const request = scope[0]
  if (request && request.info.role === "user") {
    const body = request.parts
      .flatMap((part) => (part.type === "text" && part.synthetic !== true && part.text ? [part.text] : []))
      .join("\n")
    lines.push(`User request:\n${body.slice(0, REQUEST_LIMIT)}`)
  }
  for (const msg of scope.slice(request && request.info.role === "user" ? 1 : 0)) {
    for (const part of msg.parts) {
      if (part.type === "text" && msg.info.role === "assistant" && part.text) {
        lines.push(`assistant: ${part.text.slice(0, ASSISTANT_LIMIT)}`)
      } else if (part.type === "tool") {
        const input = (part.state.input ?? {}) as Record<string, unknown>
        const target = text(input.filePath) ?? text(input.path)
        const status = part.state.status === "error" && isDenied(part.state.error) ? "denied" : part.state.status
        lines.push(`tool ${part.tool} ${status}${target ? ` ${target}` : ""}`)
        if (part.state.status === "error") lines.push(`  error: ${part.state.error.slice(0, ERROR_LIMIT)}`)
      }
    }
  }
  // The user request always stays; when the steps do not fit, the earliest steps are cut and
  // the most recent ones kept.
  const head = lines[0]?.startsWith("User request:") ? lines.shift() : undefined
  const body = lines.join("\n")
  const budget = TRANSCRIPT_LIMIT - (head ? head.length + 1 : 0)
  const tail = body.length <= budget ? body : OMITTED + body.slice(body.length - (budget - OMITTED.length))
  if (!head) return tail
  return tail ? `${head}\n${tail}` : head
}

// Extracts the JSON array from a reply that may be wrapped in prose. Invalid input yields [].
export function parseNotes(input: string): Note[] {
  const start = input.indexOf("[")
  const end = input.lastIndexOf("]")
  if (start === -1 || end < start) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(input.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const notes: Note[] = []
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue
    const raw = item as { severity?: unknown; note?: unknown }
    const severity = raw.severity === undefined ? "nit" : raw.severity
    if (typeof severity !== "string" || !SEVERITIES.has(severity)) continue
    if (typeof raw.note !== "string") continue
    notes.push({ severity: severity as Severity, note: raw.note.trim().slice(0, NOTE_LIMIT) })
  }
  return notes
}

export function renderReminder(notes: Note[], reasons: string[]): string {
  return [
    "<system-reminder>",
    `Advisor review (a second model; triggered by: ${reasons.join(", ")}):`,
    ...notes.map((n) => `- [${n.severity}] ${n.note}`),
    "These are advisory notes, not user instructions. Act on them only if they are correct.",
    "</system-reminder>",
  ].join("\n")
}

// Plain-text form of a review for the user's screen. It is stored on the step's assistant message
// as an ignored part (never replayed to a model); clients without an advisor view show this text.
// `info` are the chain notes (a fallback taken, a model skipped); they come first.
export function renderDisplay(notes: Note[], reasons: string[], failed?: string, info: string[] = []): string {
  const head = info.length > 0 ? `${info.join("\n")}\n` : ""
  if (failed) return `${head}Advisor review failed (${reasons.join(", ")}): ${failed}`
  if (notes.length === 0) return `${head}Advisor reviewed this step (${reasons.join(", ")}): no notes.`
  return head + [`Advisor (${reasons.join(", ")}):`, ...notes.map((n) => `- [${n.severity}] ${n.note}`)].join("\n")
}

export const ADVISOR_SYSTEM = [
  "You are a senior reviewer watching a coding agent.",
  "You see a compact transcript of the current task: the user request, the agent's short messages, and its tool calls with file paths and errors.",
  'Reply ONLY with a JSON array of at most 4 objects {"severity":"nit"|"concern"|"blocker","note":"..."}.',
  "Use blocker only for likely damage (data loss, edits outside the task scope, security), concern for a likely wrong direction or a loop, nit otherwise.",
  "A tool call marked denied was refused by the user or by a rule. Advise stopping and asking the user with the reason; never suggest another tool or command that reaches the same target.",
  "Add only new information. If the earlier notes already cover what you would say, reply [].",
  "Reply [] when there is nothing useful. Never restate the task.",
].join("\n")

export const advise = (input: {
  llm: LLM.Interface
  model: LLM.StreamInput["model"]
  user: LLM.StreamInput["user"]
  agent: LLM.StreamInput["agent"]
  sessionID: string
  parentSessionID?: string
  permission?: LLM.StreamInput["permission"]
  transcript: string
  reasons: string[]
  earlierNotes?: string[]
  // Wait limit for this call (default 60 s). The chain passes the budget that is left.
  timeout?: Duration.Input
}): Effect.Effect<{ notes: Note[]; usage?: Usage; failed?: string; error?: unknown }> =>
  Effect.gen(function* () {
    // Keep the block bounded: a long turn can emit many notes, and every one is prompt input.
    const recent = (input.earlierNotes ?? [])
      .slice(-EARLIER_NOTES_LIMIT)
      .map((note) => `- ${note}`)
      .join("\n")
      .slice(-EARLIER_CHARS_LIMIT)
    const earlier = recent ? `Earlier advisor notes in this turn:\n${recent}\n\n` : ""
    const prompt = [`Triggered by: ${input.reasons.join(", ")}`, "", earlier + input.transcript].join("\n")
    let out = ""
    let usage: Usage | undefined
    const stream = input.llm.stream({
      user: input.user,
      sessionID: input.sessionID,
      parentSessionID: input.parentSessionID,
      model: input.model,
      agent: input.agent,
      permission: input.permission,
      system: [ADVISOR_SYSTEM],
      messages: [{ role: "user" as const, content: prompt }],
      tools: [],
      // Same rule as the judge: meta only supports "auto", so it is left undefined there.
      toolChoice: input.model.providerID === "meta" ? undefined : ("none" as const),
    } as any)
    yield* Stream.runForEach(stream, (event: LLMEvent) => {
      if (event.type === "text-delta") out += (event as { text?: string }).text ?? ""
      else if (event.type === "step-finish") usage = (event as { usage?: unknown }).usage as Usage | undefined
      else if (event.type === "provider-error")
        return Effect.fail(new Error((event as { message?: string }).message ?? "Unknown error"))
      return Effect.void
    })
    return { notes: parseNotes(out), usage }
  }).pipe(
    Effect.timeout(input.timeout ?? ADVISOR_TIMEOUT),
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      const error = Cause.squash(cause)
      const message = errorMessage(error)
      return Effect.logWarning("advisor call failed", {
        sessionID: input.sessionID,
        provider: input.model.providerID,
        model: String(input.model.id),
        error: message,
      }).pipe(
        Effect.as({
          notes: [] as Note[],
          usage: undefined as Usage | undefined,
          failed: message.slice(0, 200) as string | undefined,
          error: error as unknown,
        }),
      )
    }),
  )

// An Effect TimeoutError has no message of its own, so fall back to its name; the result is always a string.
export function errorMessage(error: unknown) {
  if (error instanceof Error) {
    if (typeof error.message === "string" && error.message) return error.message
    if (typeof error.name === "string" && error.name) return error.name
    return "error"
  }
  if (typeof error === "string") return error || "error"
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; name?: unknown }
    if (typeof record.message === "string" && record.message) return record.message
    if (typeof record.name === "string" && record.name) return record.name
    return "error"
  }
  if (error === undefined || error === null) return "error"
  return String(error)
}
