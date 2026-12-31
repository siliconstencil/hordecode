import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer, Context, Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Snapshot } from "../snapshot"
import { Storage } from "@/storage/storage"
import { Session } from "./session"
import { MessageV2 } from "./message-v2"
import { SessionID, MessageID, PartID } from "./schema"
import { SessionRunState } from "./run-state"
import { SessionSummary } from "./summary"

export const RevertInput = Schema.Struct({
  sessionID: SessionID,
  messageID: MessageID,
  partID: Schema.optional(PartID),
})
export type RevertInput = Schema.Schema.Type<typeof RevertInput>

export interface Interface {
  readonly revert: (input: RevertInput) => Effect.Effect<Session.Info, Session.BusyError>
  readonly unrevert: (input: { sessionID: SessionID }) => Effect.Effect<Session.Info, Session.BusyError>
  readonly cleanup: (session: Session.Info) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRevert") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const snap = yield* Snapshot.Service
    const storage = yield* Storage.Service
    const events = yield* EventV2Bridge.Service
    const summary = yield* SessionSummary.Service
    const state = yield* SessionRunState.Service

    // MiMo 0.1.12 revert.ts:43 reads every agent's messages from one shared
    // session; Hordecode subagents are child sessions, so walk descendants.
    const descendantMessages = Effect.fnUntraced(function* (parentID: SessionID, since: number) {
      const messages: { time: number; message: SessionV1.WithParts }[] = []
      const seen = new Set<SessionID>()
      const walk: (id: SessionID) => Effect.Effect<void> = (id) =>
        Effect.gen(function* () {
          if (seen.has(id)) return
          seen.add(id)
          const kids = yield* sessions.children(id).pipe(Effect.orDie)
          for (const kid of kids) {
            if (kid.time.created >= since) {
              // MiMo 0.1.12 packages/opencode/src/session/revert.ts:43 reads every agent slice.
              const list = yield* sessions.messages({ sessionID: kid.id, agentID: "*" }).pipe(Effect.orDie)
              for (const message of list) messages.push({ time: message.info.time.created, message })
            }
            yield* walk(kid.id)
          }
        })
      yield* walk(parentID)
      return messages
    })

    // opencode-1.19.6 revert.ts:39 and MiMo 0.1.12 revert.ts:42 reject a revert
    // while the addressed session is busy, but they know nothing of child
    // sessions. A descendant turn inside the reverted range may still be
    // writing: its patch part is written only when the turn ends, so restoring
    // now would leave that write in the working tree. Reject busy
    // until the in-range descendants idle, like the guard above.
    const assertDescendantsIdle = Effect.fnUntraced(function* (parentID: SessionID, since: number) {
      const seen = new Set<SessionID>()
      const walk: (id: SessionID) => Effect.Effect<void, Session.BusyError> = (id) =>
        Effect.gen(function* () {
          if (seen.has(id)) return
          seen.add(id)
          const kids = yield* sessions.children(id).pipe(Effect.orDie)
          for (const kid of kids) {
            if (kid.time.created >= since && (yield* state.isBusy(kid.id))) {
              yield* new Session.BusyError({ sessionID: kid.id })
            }
            yield* walk(kid.id)
          }
        })
      yield* walk(parentID)
    })

    const revert = Effect.fn("SessionRevert.revert")(function* (input: RevertInput) {
      yield* state.assertNotBusy(input.sessionID)
      // MiMo 0.1.12 packages/opencode/src/session/revert.ts:43 reads every agent slice.
      const all = yield* sessions.messages({ sessionID: input.sessionID, agentID: "*" }).pipe(Effect.orDie)
      let lastUser: SessionV1.User | undefined
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)

      let rev: Session.Info["revert"]
      const patches: { time: number; patch: Snapshot.Patch }[] = []
      for (const msg of all) {
        if (msg.info.role === "user") lastUser = msg.info
        const remaining = []
        for (const part of msg.parts) {
          if (rev) {
            if (part.type === "patch") patches.push({ time: msg.info.time.created, patch: part })
            continue
          }

          if (!rev) {
            if ((msg.info.id === input.messageID && !input.partID) || part.id === input.partID) {
              const partID = remaining.some((item) => ["text", "tool"].includes(item.type)) ? input.partID : undefined
              rev = {
                messageID: !partID && lastUser ? lastUser.id : msg.info.id,
                partID,
              }
            }
            remaining.push(part)
          }
        }
      }

      if (!rev) return session

      const revMessage = all.find((msg) => msg.info.id === rev.messageID)
      const since = revMessage ? revMessage.info.time.created : 0
      yield* assertDescendantsIdle(input.sessionID, since)
      // MiMo 0.1.12 revert.ts:43: children created at or after the revert
      // point belong to the reverted range; merge their patches by time.
      const descendants = yield* descendantMessages(input.sessionID, since)
      const treePatches = [
        ...patches,
        ...descendants.flatMap((entry) =>
          entry.message.parts.flatMap((part) => (part.type === "patch" ? [{ time: entry.time, patch: part }] : [])),
        ),
      ]
      treePatches.sort((a, b) => a.time - b.time)

      rev.snapshot = session.revert?.snapshot ?? (yield* snap.track())
      if (session.revert?.snapshot) yield* snap.restore(session.revert.snapshot)
      yield* snap.revert(treePatches.map((entry) => entry.patch))
      if (rev.snapshot) rev.diff = yield* snap.diff(rev.snapshot)
      const index = all.findIndex((msg) => msg.info.id === rev.messageID)
      const range = index < 0 ? [] : all.slice(index)
      // The diff must describe every file reverted above, so the addressed
      // session's suffix is merged with the same in-range descendant messages
      // and ordered by time.
      const diffMessages = [...range, ...descendants.map((entry) => entry.message)].sort(
        (a, b) => a.info.time.created - b.info.time.created,
      )
      const diffs = yield* summary.computeDiff({ messages: diffMessages })
      yield* storage.write(["session_diff", input.sessionID], diffs).pipe(Effect.ignore)
      yield* events.publish(Session.Event.Diff, { sessionID: input.sessionID, diff: diffs })
      yield* sessions.setRevert({
        sessionID: input.sessionID,
        revert: rev,
        summary: {
          additions: diffs.reduce((sum, x) => sum + x.additions, 0),
          deletions: diffs.reduce((sum, x) => sum + x.deletions, 0),
          files: diffs.length,
        },
      })
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    const unrevert = Effect.fn("SessionRevert.unrevert")(function* (input: { sessionID: SessionID }) {
      yield* Effect.logInfo("unreverting", { sessionID: input.sessionID })
      yield* state.assertNotBusy(input.sessionID)
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      const current = session.revert
      if (!current) return session
      // Unrevert restores the snapshot taken at the revert point, undoing the
      // same descendant patches revert merged. A descendant turn inside that
      // range may still be writing; its patch part is written only when the
      // turn ends, so restoring now would race the live write. Reject
      // busy until those in-range descendants idle, exactly as revert does.
      // MiMo 0.1.12 revert.ts has no unrevert message read; read every agent slice.
      const messages = yield* sessions.messages({ sessionID: input.sessionID, agentID: "*" }).pipe(Effect.orDie)
      const revMessage = messages.find((msg) => msg.info.id === current.messageID)
      const since = revMessage ? revMessage.info.time.created : 0
      yield* assertDescendantsIdle(input.sessionID, since)
      if (current.snapshot) yield* snap.restore(current.snapshot)
      yield* sessions.clearRevert(input.sessionID)
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    const cleanup = Effect.fn("SessionRevert.cleanup")(function* (session: Session.Info) {
      if (!session.revert) return
      const sessionID = session.id
      // MiMo 0.1.12 packages/opencode/src/session/revert.ts:106 reads every agent slice.
      const msgs = yield* sessions.messages({ sessionID, agentID: "*" }).pipe(Effect.orDie)
      const messageID = session.revert.messageID
      const index = msgs.findIndex((msg) => msg.info.id === messageID)
      const target = index < 0 ? undefined : msgs[index]
      const remove = index < 0 ? [] : msgs.slice(index + (session.revert.partID ? 1 : 0))
      for (const msg of remove) {
        yield* sessions.removeMessage({ sessionID, messageID: msg.info.id })
      }
      if (session.revert.partID && target) {
        const partID = session.revert.partID
        const idx = target.parts.findIndex((part) => part.id === partID)
        if (idx >= 0) {
          const removeParts = target.parts.slice(idx)
          target.parts = target.parts.slice(0, idx)
          for (const part of removeParts) {
            yield* sessions.removePart({ sessionID, messageID: target.info.id, partID: part.id })
          }
        }
      }
      yield* sessions.clearRevert(sessionID)
    })

    return Service.of({ revert, unrevert, cleanup })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Session.node, Snapshot.node, Storage.node, EventV2Bridge.node, SessionSummary.node, SessionRunState.node],
})

export * as SessionRevert from "./revert"
