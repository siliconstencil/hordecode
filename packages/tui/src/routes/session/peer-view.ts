// Hordecode-own (peer visibility): pure view data for messages between sessions. opencode 1.19.6 and MiMo
// 0.1.12 have no cross-session channel, so there is no reference renderer.
const PEER_TOOLS = new Set(["session", "peer_send", "peer_receipt"])

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

const text = (value: unknown) => (typeof value === "string" ? value : "")
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

// The tool output is a JSON receipt for the model; the card shows a one-line summary.
export function receiptLine(output: string): string {
  const raw = output.trim()
  if (!raw.startsWith("{") && !raw.startsWith("[")) return raw
  try {
    const value = JSON.parse(raw)
    const rows = Array.isArray(value) ? value : [value]
    return rows
      .map((row) => {
        const r = record(row) ?? {}
        const parts = [text(r.state) || text(r.status), r.duplicate === true ? "duplicate" : ""]
        const id = text(r.messageId) || text(r.message_id)
        return [parts.filter(Boolean).join(", ") || "receipt", id && `message ${id}`].filter(Boolean).join(" - ")
      })
      .join("\n")
  } catch {
    return raw
  }
}

export function peerToolView(input: { tool: string; metadata: unknown; output?: string }) {
  if (!PEER_TOOLS.has(input.tool)) return undefined
  const peer = record(record(input.metadata)?.peer)
  if (!peer) return undefined
  const to = text(peer.to)
  const name = text(peer.toName)
  const action = input.tool === "session" ? `session ${text(peer.action)}` : input.tool
  return {
    title: `# ${action} -> ${name ? `${name} (${to})` : to}`,
    sent: text(peer.text),
    // A send is answered later, if at all: its tool output is the delivery receipt.
    replyLabel: peer.action === "ask" ? "reply" : "result",
    reply: receiptLine(input.output ?? ""),
    cost: number(peer.cost),
    state: text(peer.state),
    to,
    messageID: text(peer.messageId),
  }
}

// The reply to a sent peer message: it must quote the sent message id and come from the session it was sent to,
// so no other peer can put text on this card.
export function peerReply(
  parts: ReadonlyArray<{ type: string; synthetic?: boolean; metadata?: unknown }>,
  to: string,
  messageID: string,
) {
  if (!messageID) return ""
  return parts
    .flatMap((part) => {
      const metadata = record(part.metadata)
      if (part.type !== "text" || !part.synthetic || metadata?.peer !== "peer-db/1") return []
      if (metadata.peer_from !== to || metadata.peer_reply_to !== messageID) return []
      return [text(metadata.peer_text)]
    })
    .join("\n")
}

export function peerUserView(parts: ReadonlyArray<{ type: string; synthetic?: boolean; metadata?: unknown }>) {
  return parts.flatMap((part) => {
    const metadata = record(part.metadata)
    if (part.type !== "text" || !part.synthetic || metadata?.peer !== "peer-db/1") return []
    const from = text(metadata.peer_from) || text(metadata.peer_sender_instance_id)
    const name = text(metadata.peer_from_name)
    // A session-less CLI send carries only an instance id; name it by its directory instead.
    const dir = text(metadata.peer_sender_directory).replace(/\/+$/, "").split("/").pop() ?? ""
    const label = name || (from.startsWith("ses_") || !dir ? from : `${dir} (cli)`)
    const kind = from.startsWith("ins_") ? "instance" : "session"
    return [{ title: `Message from ${kind} ${name ? `${name} (${from})` : from}`, from: label, body: text(metadata.peer_text) }]
  })
}

export function peerNoteView(metadata: unknown) {
  const note = record(record(metadata)?.exchange)
  if (!note) return undefined
  const from = text(note.from)
  const name = text(note.fromName)
  return {
    title: `Message from session ${name ? `${name} (${from})` : from}`,
    // The folded line matches the peer message fold ("@name"), the id stays in the title.
    short: `Question from @${name || from}`,
    question: text(note.question),
    reply: text(note.reply),
    tools: Array.isArray(note.tools) ? note.tools.map(String) : [],
    state: text(note.state),
    durationMs: number(note.durationMs),
    cost: number(note.cost),
  }
}

// Whether another session is being answered about this one right now, so Esc has something to stop.
export function hasOpenExchange(parts: ReadonlyArray<object>) {
  return parts.some((part) => {
    const metadata = record(record(part)?.metadata)
    // "delivered" is a `session send` turn that another process is running.
    return record(metadata?.exchange)?.state === "answering" || metadata?.peer_state === "delivered"
  })
}

// Hordecode-own: an incoming peer message folds to one line like Claude Code's
// "Message from @x: ... (ctrl+o to expand)"; the full text opens on click.
export function peerPreview(body: string, width = 100): { line: string; more: boolean } {
  const flat = body.replace(/\s+/g, " ").trim()
  if (flat.length <= width && !body.trim().includes("\n")) return { line: flat, more: false }
  return { line: flat.slice(0, width).trimEnd() + "...", more: true }
}

// Hordecode-own (Claude Code pattern): peer messages this session sent and that no message
// from the target has followed yet. A reply (reply_to set), a refused send and a send older than the window are not
// waiting. Cleared by any later peer message from that session, quoted or not.
// An informational send (no reply expected) kept "waiting" for 21m; peer_send cannot say whether
// it expects a reply until the 0.1.10 envelope, so the line states only the fact and fades after 10 min.
export const WAIT_WINDOW_MS = 10 * 60_000
// An answer that arrives while the agent keeps working scrolls out of view; the waiting
// line turns into "@x answered" for this long, click jumps to it.
export const ANSWERED_SHOW_MS = 2 * 60_000
export function peerAnswered(
  messages: ReadonlyArray<{
    id?: string
    time: number
    parts: ReadonlyArray<{ type: string; tool?: string; synthetic?: boolean; metadata?: unknown }>
  }>,
  now = Date.now(),
) {
  const waiting = new Map<string, string>()
  const answered = new Map<string, { name: string; at: number; messageID: string }>()
  for (const message of messages) {
    for (const part of message.parts) {
      const metadata = record(part.metadata)
      if (part.type === "text" && part.synthetic && metadata?.peer === "peer-db/1") {
        const from = text(metadata.peer_from)
        const name = waiting.get(from)
        if (name !== undefined) answered.set(from, { name, at: message.time, messageID: message.id ?? "" })
        waiting.delete(from)
        continue
      }
      // A tool part keeps its metadata on state (reading part.metadata found nothing).
      const toolMeta = record(record((part as { state?: unknown }).state)?.metadata)
      if (part.type !== "tool" || part.tool !== "peer_send" || !toolMeta) continue
      const peer = record(toolMeta.peer)
      if (!peer || toolMeta.reason || text(peer.replyTo) || !text(peer.messageId)) continue
      const to = text(peer.to)
      if (to) {
        waiting.set(to, text(peer.toName) || to)
        answered.delete(to)
      }
    }
  }
  return [...answered.entries()]
    .filter(([, value]) => now - value.at < ANSWERED_SHOW_MS)
    .map(([from, value]) => ({ from, ...value }))
}
export function peerWaiting(
  messages: ReadonlyArray<{
    time: number
    parts: ReadonlyArray<{ type: string; tool?: string; synthetic?: boolean; metadata?: unknown }>
  }>,
  now = Date.now(),
) {
  const waiting = new Map<string, { name: string; since: number }>()
  for (const message of messages) {
    for (const part of message.parts) {
      const metadata = record(part.metadata)
      if (part.type === "text" && part.synthetic && metadata?.peer === "peer-db/1") {
        waiting.delete(text(metadata.peer_from))
        continue
      }
      // A tool part keeps its metadata on state (reading part.metadata found nothing).
      const toolMeta = record(record((part as { state?: unknown }).state)?.metadata)
      if (part.type !== "tool" || part.tool !== "peer_send" || !toolMeta) continue
      const peer = record(toolMeta.peer)
      if (!peer || toolMeta.reason || text(peer.replyTo) || !text(peer.messageId)) continue
      const to = text(peer.to)
      if (to) waiting.set(to, { name: text(peer.toName) || to, since: message.time })
    }
  }
  return [...waiting.entries()]
    .filter(([, value]) => now - value.since < WAIT_WINDOW_MS)
    .map(([to, value]) => ({ to, name: value.name, since: value.since }))
}
