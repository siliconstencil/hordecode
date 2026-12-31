import { Effect } from "effect"
import { PartID, type SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import { PeerExchange } from "./exchange"

// Hordecode-own (peer visibility): the receiver's transcript shows a question another session asked about it.
// The note is an `ignored` text part on the receiver's newest answer, the same display-only mechanism as the
// advisor's note: the model never reads it and no turn starts because of it.
export interface Note {
  readonly id: string
  readonly lane: string
  readonly from: string
  readonly fromName: string
  state: string
  readonly question: string
  reply?: string
  tools?: string[]
  durationMs?: number
  cost?: number
}

export function renderNote(note: Note) {
  return [
    `Message from session ${note.fromName || note.from} (${note.from})`,
    `> ${note.question}`,
    ...(note.tools?.length ? [`tools: ${note.tools.join(", ")}`] : []),
    ...(note.reply ? [`reply sent: ${note.reply}`] : []),
    `state: ${note.state}`,
  ].join("\n")
}

export const writeNote = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  target: SessionID,
  note: Note,
  previous?: { messageID: string; partID: string },
) {
  const messageID =
    previous?.messageID ??
    (yield* sessions.findMessage(target, (m) => m.info.role === "assistant", { agentID: "*" }).pipe(
      Effect.map((found) => (found._tag === "Some" ? found.value.info.id : undefined)),
      Effect.orElseSucceed(() => undefined),
    ))
  if (!messageID) return undefined
  const partID = previous?.partID ?? PartID.ascending()
  const now = Date.now()
  yield* sessions.updatePart({
    id: partID as PartID,
    messageID: messageID as never,
    sessionID: target,
    type: "text",
    text: renderNote(note),
    synthetic: true,
    ignored: true,
    time: { start: now, end: now },
    metadata: { exchange: { ...note } },
  })
  // The part id is stored before the revision moves, so a watching process reads the final part.
  yield* PeerExchange.update(note.id, { part_id: partID })
  return { messageID: messageID as string, partID: partID as string }
})

export * as PeerNote from "./note"
