import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer, Context, Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Snapshot } from "@/snapshot"
import { Session } from "./session"
import { SessionID, MessageID } from "./schema"
import { Config } from "@/config/config"

function unquoteGitPath(input: string) {
  if (!input.startsWith('"')) return input
  if (!input.endsWith('"')) return input
  const body = input.slice(1, -1)
  const bytes: number[] = []

  for (let i = 0; i < body.length; i++) {
    const char = body[i]!
    if (char !== "\\") {
      bytes.push(char.charCodeAt(0))
      continue
    }

    const next = body[i + 1]
    if (!next) {
      bytes.push("\\".charCodeAt(0))
      continue
    }

    if (next >= "0" && next <= "7") {
      const chunk = body.slice(i + 1, i + 4)
      const match = chunk.match(/^[0-7]{1,3}/)
      if (!match) {
        bytes.push(next.charCodeAt(0))
        i++
        continue
      }
      bytes.push(parseInt(match[0], 8))
      i += match[0].length
      continue
    }

    const escaped =
      next === "n"
        ? "\n"
        : next === "r"
          ? "\r"
          : next === "t"
            ? "\t"
            : next === "b"
              ? "\b"
              : next === "f"
                ? "\f"
                : next === "v"
                  ? "\v"
                  : next === "\\" || next === '"'
                    ? next
                    : undefined

    bytes.push((escaped ?? next).charCodeAt(0))
    i++
  }

  return Buffer.from(bytes).toString()
}

// Shared by summarize()'s live push and diff()'s REST no-messageID branch --
// both must agree on what "the session's diffs" means, or the TUI's
// session.diff event handler (which replaces its whole panel state per
// event, not merges) will wipe out earlier turns' diffs on any later turn
// that touches no files.
function aggregateDiffs(all: SessionV1.WithParts[]): Snapshot.FileDiff[] {
  const allDiffs: Snapshot.FileDiff[] = []
  for (const m of all) {
    if (m.info.role !== "user") continue
    if (!m.info.summary) continue
    allDiffs.push(...m.info.summary.diffs)
  }
  const seen = new Set<string>()
  const deduped = allDiffs.filter((item) => {
    if (!item.file || seen.has(item.file)) return false
    seen.add(item.file)
    return true
  })
  return deduped.map((item) => {
    if (item.file === undefined) return item
    const file = unquoteGitPath(item.file)
    if (file === item.file) return item
    return { ...item, file }
  })
}

export interface Interface {
  readonly summarize: (input: { sessionID: SessionID; messageID: MessageID }) => Effect.Effect<void>
  readonly diff: (input: { sessionID: SessionID; messageID?: MessageID }) => Effect.Effect<Snapshot.FileDiff[]>
  readonly computeDiff: (input: { messages: SessionV1.WithParts[] }) => Effect.Effect<Snapshot.FileDiff[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionSummary") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const snapshot = yield* Snapshot.Service
    const events = yield* EventV2Bridge.Service
    const config = yield* Config.Service

    const computeDiff = Effect.fn("SessionSummary.computeDiff")(function* (input: { messages: SessionV1.WithParts[] }) {
      let from: string | undefined
      let to: string | undefined
      let observedTo = Number.NEGATIVE_INFINITY
      for (const item of input.messages) {
        if (!from) {
          for (const part of item.parts) {
            if (part.type === "step-start" && part.snapshot) {
              from = part.snapshot
              break
            }
          }
        }
        let finish: string | undefined
        for (const part of item.parts) {
          if (part.type === "step-finish" && part.snapshot) finish = part.snapshot
        }
        if (!finish) continue
        // A background child's message can be created before the parent's last
        // message yet finish afterwards. Pick `to` by when each message was
        // observed, not by message creation order, so the diff covers it.
        const observed =
          item.info.role === "assistant" ? (item.info.time.completed ?? item.info.time.created) : item.info.time.created
        if (observed >= observedTo) {
          to = finish
          observedTo = observed
        }
      }
      if (from && to) return yield* snapshot.diffFull(from, to)
      return []
    })

    const summarize = Effect.fn("SessionSummary.summarize")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
    }) {
      if ((yield* config.get()).snapshot === false) return
      // Ported from MiMo 0.1.12 packages/opencode/src/session/summary.ts:106:
      // summarize the main slice only; subagent slices own separate diffs.
      const all = yield* sessions.messages({ sessionID: input.sessionID, agentID: "main" }).pipe(Effect.orDie)
      if (!all.length) return

      const messages = all.filter(
        (m) => m.info.id === input.messageID || (m.info.role === "assistant" && m.info.parentID === input.messageID),
      )
      const target = messages.find((m) => m.info.id === input.messageID)
      if (!target || target.info.role !== "user") return
      const msgDiffs = yield* computeDiff({ messages })
      target.info.summary = { ...target.info.summary, diffs: msgDiffs }
      yield* sessions.updateMessage(target.info)
      const aggregate = aggregateDiffs(all)
      yield* events.publish(Session.Event.Diff, { sessionID: input.sessionID, diff: aggregate })
      yield* sessions.setSummary({
        sessionID: input.sessionID,
        summary: {
          additions: aggregate.reduce((sum, x) => sum + x.additions, 0),
          deletions: aggregate.reduce((sum, x) => sum + x.deletions, 0),
          files: aggregate.length,
        },
      })
    })

    const diff = Effect.fn("SessionSummary.diff")(function* (input: { sessionID: SessionID; messageID?: MessageID }) {
      // MiMo 0.1.12 packages/opencode/src/session/summary.ts:133 reads every agent slice.
      const all = yield* sessions.messages({ sessionID: input.sessionID, agentID: "*" }).pipe(Effect.orDie)
      if (!input.messageID) return aggregateDiffs(all)
      const message = all.find((item) => item.info.id === input.messageID)
      if (!message || message.info.role !== "user") return []
      const diffs = message.info.summary?.diffs ?? []
      return diffs.map((item) => {
        if (item.file === undefined) return item
        const file = unquoteGitPath(item.file)
        if (file === item.file) return item
        return { ...item, file }
      })
    })

    return Service.of({ summarize, diff, computeDiff })
  }),
)

export const DiffInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
})
export type DiffInput = Schema.Schema.Type<typeof DiffInput>

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Session.node, Snapshot.node, EventV2Bridge.node, Config.node],
})

export * as SessionSummary from "./summary"
