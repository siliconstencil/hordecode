// Hordecode-own: queued prompts and the interrupt.
// opencode 1.19.6 stores a prompt sent during a busy turn as a user message after the running assistant message; the
// loop answers it when the turn ends. Measured: Esc twice aborts the turn and the queued message is never
// answered. opencode 2.5.0 adds "steer / queue / cancel" on a pending prompt (routes/session/index.tsx:838) through its
// 2.x session inbox, which 1.x does not have. Here the same user-visible result is built from 1.x pieces: abort, wait
// for idle (the server refuses message deletes while busy), delete the queued messages, then either re-send them now
// (Send now) or hand their text back to the prompt (Esc). MiMo 0.1.18 has no equivalent.

export const QUEUE_LEFT_TEXT = "The turn did not stop in time. Your queued message is still in the session."

type Msg = { id: string; role: string }
type Part = {
  type: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  source?: unknown
}

/** User messages after the last assistant message: the ones still waiting for an answer. */
export function queuedMessages<T extends Msg>(messages: readonly T[]): T[] {
  const last = messages.findLastIndex((m) => m.role === "assistant")
  return messages.slice(last + 1).filter((m) => m.role === "user")
}

/** What the user typed and attached in one queued message; system notes and server ids are left out. */
function own(parts: readonly Part[]) {
  const text = parts
    .filter((p) => p.type === "text" && !p.synthetic && !p.ignored && p.text)
    .map((p) => p.text!.trim())
    .join("\n")
  return { text, attached: parts.filter((p) => p.type === "file" || p.type === "agent") }
}

function place(part: Part, text: string, from: number, offset: number) {
  const { id: _id, messageID: _messageID, sessionID: _sessionID, ...rest } = part as Part & Record<string, unknown>
  const source = part.source as { value?: string; text?: { value?: string } } | undefined
  const value = part.type === "agent" ? source?.value : source?.text?.value
  const at = value ? text.indexOf(value, from) : -1
  if (!value || at === -1) return { part: rest as Part, next: from }
  const range = { start: offset + at, end: offset + at + value.length }
  return {
    part: {
      ...rest,
      source: part.type === "agent" ? { ...source, ...range } : { ...source, text: { ...source!.text, ...range } },
    } as Part,
    next: at + value.length,
  }
}

/** Text and attachments of queued messages, in order; attachment positions point into the joined text. */
export function queuedContent(messages: readonly Msg[], parts: (id: string) => readonly Part[]) {
  let text = ""
  const attached: Part[] = []
  for (const message of messages) {
    const item = own(parts(message.id))
    if (item.text && text) text += "\n\n"
    const offset = text.length
    let from = 0
    for (const part of item.attached) {
      const placed = place(part, item.text, from, offset)
      from = placed.next
      attached.push(placed.part)
    }
    text += item.text
  }
  return { text, parts: attached }
}

/** Plain text of queued messages, in order. */
export function queuedText(messages: readonly Msg[], parts: (id: string) => readonly Part[]): string {
  return queuedContent(messages, parts).text
}

type Client = {
  session: {
    abort(input: { sessionID: string }): Promise<unknown>
    deleteMessage(input: { sessionID: string; messageID: string }): Promise<unknown>
  }
}

/** The SDK reports a refused request in `error`; it does not throw. */
export function requestFailed(result: unknown): boolean {
  return !!result && typeof result === "object" && "error" in result && result.error !== undefined
}

/**
 * Abort the running turn, wait until the session is idle (bounded), delete the queued messages and return their text and
 * attachments. Only a message the server really deleted is returned, so nothing is sent twice and nothing is lost; `left`
 * counts the user's messages still queued. Returns undefined when nothing is queued.
 */
export async function takeQueued<T extends Msg>(input: {
  client: Client
  sessionID: string
  messages: () => readonly T[]
  parts: (id: string) => readonly Part[]
  idle: () => boolean
  timeoutMs?: number
}): Promise<{ text: string; parts: Part[]; messages: T[]; left: number } | undefined> {
  if (queuedMessages(input.messages()).length === 0) return undefined
  await input.client.session.abort({ sessionID: input.sessionID }).catch(() => undefined)
  const deadline = Date.now() + (input.timeoutMs ?? 5000)
  while (!input.idle() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  const queued = queuedMessages(input.messages())
    .map((message) => ({ message, parts: [...input.parts(message.id)] }))
    .filter((item) => {
      const content = own(item.parts)
      return content.text.length > 0 || content.attached.length > 0
    })
  const taken: typeof queued = []
  if (input.idle())
    for (const item of queued) {
      const deleted = await input.client.session
        .deleteMessage({ sessionID: input.sessionID, messageID: item.message.id })
        .then((result) => !requestFailed(result))
        .catch(() => false)
      if (deleted) taken.push(item)
    }
  const messages = taken.map((item) => item.message)
  const content = queuedContent(messages, (id) => taken.find((item) => item.message.id === id)?.parts ?? [])
  return { ...content, messages, left: queued.length - taken.length }
}
