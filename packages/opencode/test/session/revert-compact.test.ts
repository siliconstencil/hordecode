import { describe, expect } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import fs from "fs/promises"
import path from "path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { Session } from "@/session/session"
import { Storage } from "@/storage/storage"

import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageV2 } from "../../src/session/message-v2"
import { Snapshot } from "../../src/snapshot"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Session.node,
      SessionRevert.node,
      SessionRunState.node,
      Snapshot.node,
      Storage.node,
      SessionProjector.node,
      CrossSpawnSpawner.node,
    ]),
  ),
)

const user = Effect.fn("test.user")(function* (sessionID: SessionID, agent = "default") {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID,
    agent,
    model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
    time: { created: Date.now() },
  })
})

const userAt = Effect.fn("test.userAt")(function* (sessionID: SessionID, id: string, created: number) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.make(id),
    role: "user" as const,
    sessionID,
    agent: "default",
    model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
    time: { created },
  })
})

const assistant = Effect.fn("test.assistant")(function* (sessionID: SessionID, parentID: MessageID, dir: string) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "assistant" as const,
    sessionID,
    mode: "default",
    agent: "default",
    path: { cwd: dir, root: dir },
    cost: 0,
    tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ModelV2.ID.make("gpt-4"),
    providerID: ProviderV2.ID.make("openai"),
    parentID,
    time: { created: Date.now() },
    finish: "end_turn",
  })
})

const userSlice = Effect.fn("test.userSlice")(function* (sessionID: SessionID, agent: string, agentID: string) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID,
    agent,
    agentID,
    model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
    time: { created: Date.now() },
  })
})

const assistantSlice = Effect.fn("test.assistantSlice")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  dir: string,
  agent: string,
  agentID: string,
) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "assistant" as const,
    sessionID,
    mode: "default",
    agent,
    agentID,
    path: { cwd: dir, root: dir },
    cost: 0,
    tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ModelV2.ID.make("gpt-4"),
    providerID: ProviderV2.ID.make("openai"),
    parentID,
    time: { created: Date.now() },
    finish: "end_turn",
  })
})

const text = Effect.fn("test.text")(function* (sessionID: SessionID, messageID: MessageID, content: string) {
  const session = yield* Session.Service
  return yield* session.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "text" as const,
    text: content,
  })
})

const tool = Effect.fn("test.tool")(function* (sessionID: SessionID, messageID: MessageID) {
  const session = yield* Session.Service
  return yield* session.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "tool" as const,
    tool: "bash",
    callID: "call-1",
    state: {
      status: "completed" as const,
      input: {},
      output: "done",
      title: "",
      metadata: {},
      time: { start: 0, end: 1 },
    },
  })
})

const read = (file: string) => Effect.promise(() => fs.readFile(file, "utf-8"))
const write = (file: string, text: string) => Effect.promise(() => fs.writeFile(file, text))

const tokens = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

describe("revert + compact workflow", () => {
  it.live(
    "should properly handle compact command after revert",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sessionID = info.id

          const userMsg1 = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg1.id,
            sessionID,
            type: "text",
            text: "Hello, please help me",
          })

          const assistantMsg1: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg1.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg1)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg1.id,
            sessionID,
            type: "text",
            text: "Sure, I'll help you!",
          })

          const userMsg2 = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg2.id,
            sessionID,
            type: "text",
            text: "What's the capital of France?",
          })

          const assistantMsg2: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg2.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg2)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg2.id,
            sessionID,
            type: "text",
            text: "The capital of France is Paris.",
          })

          let messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(4)
          const messageIds = messages.map((m) => m.info.id)
          expect(messageIds).toContain(userMsg1.id)
          expect(messageIds).toContain(userMsg2.id)
          expect(messageIds).toContain(assistantMsg1.id)
          expect(messageIds).toContain(assistantMsg2.id)

          yield* revert.revert({
            sessionID,
            messageID: userMsg2.id,
          })

          let sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeDefined()
          expect(sessionInfo.revert?.messageID).toBeDefined()

          messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(4)

          yield* revert.cleanup(sessionInfo)

          messages = yield* session.messages({ sessionID })
          const remainingIds = messages.map((m) => m.info.id)
          expect(messages.length).toBeLessThan(4)
          expect(remainingIds).not.toContain(userMsg2.id)
          expect(remainingIds).not.toContain(assistantMsg2.id)

          sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeUndefined()

          yield* session.remove(sessionID)
        }),
      { git: true },
    ),
  )

  it.live(
    "should properly clean up revert state before creating compaction message",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sessionID = info.id

          const userMsg = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: "default",
            model: {
              providerID: ProviderV2.ID.make("openai"),
              modelID: ModelV2.ID.make("gpt-4"),
            },
            time: {
              created: Date.now(),
            },
          })

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: userMsg.id,
            sessionID,
            type: "text",
            text: "Hello",
          })

          const assistantMsg: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID,
            mode: "default",
            agent: "default",
            path: {
              cwd: dir,
              root: dir,
            },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ModelV2.ID.make("gpt-4"),
            providerID: ProviderV2.ID.make("openai"),
            parentID: userMsg.id,
            time: {
              created: Date.now(),
            },
            finish: "end_turn",
          }
          yield* session.updateMessage(assistantMsg)

          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: assistantMsg.id,
            sessionID,
            type: "text",
            text: "Hi there!",
          })

          yield* revert.revert({
            sessionID,
            messageID: userMsg.id,
          })

          let sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeDefined()

          yield* revert.cleanup(sessionInfo)

          sessionInfo = yield* session.get(sessionID)
          expect(sessionInfo.revert).toBeUndefined()

          const messages = yield* session.messages({ sessionID })
          expect(messages.length).toBe(0)

          yield* session.remove(sessionID)
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup with partID removes parts from the revert point onward",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          const p1 = yield* text(sid, u1.id, "first part")
          const p2 = yield* tool(sid, u1.id)
          yield* text(sid, u1.id, "third part")

          yield* session.setRevert({
            sessionID: sid,
            revert: { messageID: u1.id, partID: p2.id },
            summary: { additions: 0, deletions: 0, files: 0 },
          })

          const state = yield* session.get(sid)
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          expect(msgs.length).toBe(1)
          expect(msgs[0].parts.length).toBe(1)
          expect(msgs[0].parts[0].id).toBe(p1.id)

          const cleared = yield* session.get(sid)
          expect(cleared.revert).toBeUndefined()
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup removes messages after revert point but keeps earlier ones",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          yield* text(sid, u1.id, "hello")
          const a1 = yield* assistant(sid, u1.id, dir)
          yield* text(sid, a1.id, "hi back")

          const u2 = yield* user(sid)
          yield* text(sid, u2.id, "second question")
          const a2 = yield* assistant(sid, u2.id, dir)
          yield* text(sid, a2.id, "second answer")

          yield* session.setRevert({
            sessionID: sid,
            revert: { messageID: u2.id },
            summary: { additions: 0, deletions: 0, files: 0 },
          })

          const state = yield* session.get(sid)
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          const ids = msgs.map((m) => m.info.id)
          expect(ids).toContain(u1.id)
          expect(ids).toContain(a1.id)
          expect(ids).not.toContain(u2.id)
          expect(ids).not.toContain(a2.id)
        }),
      { git: true },
    ),
  )

  it.live(
    "reverts chronological suffixes on both sides of mixed message ID ordering",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const ids = ["msg_z9-before", "msg_z1-before-wrap", "msg_a0-after-wrap", "msg_a1-after"]

          const run = Effect.fn("test.mixedIDRevert")(function* (target: number) {
            const info = yield* session.create({})
            for (const [index, id] of ids.entries()) {
              const message = yield* userAt(info.id, id, index + 1)
              yield* text(info.id, message.id, id)
            }

            const reverted = yield* revert.revert({
              sessionID: info.id,
              messageID: MessageID.make(ids[target]!),
            })
            yield* revert.cleanup(reverted)
            const remaining = yield* session.messages({ sessionID: info.id })
            yield* session.remove(info.id)
            return remaining.map((msg) => msg.info.time.created)
          })

          expect(yield* run(1)).toEqual([1])
          expect(yield* run(2)).toEqual([1, 2])
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup is a no-op when session has no revert state",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service

          const info = yield* session.create({})
          const sid = info.id

          const u1 = yield* user(sid)
          yield* text(sid, u1.id, "hello")

          const state = yield* session.get(sid)
          expect(state.revert).toBeUndefined()
          yield* revert.cleanup(state)

          const msgs = yield* session.messages({ sessionID: sid })
          expect(msgs.length).toBe(1)
        }),
      { git: true },
    ),
  )

  it.live(
    "restore messages in sequential order",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")
          yield* write(path.join(dir, "c.txt"), "c0")

          const info = yield* session.create({})
          const sid = info.id

          const turn = Effect.fn("test.turn")(function* (file: string, next: string) {
            const u = yield* user(sid)
            yield* text(sid, u.id, `${file}:${next}`)
            const a = yield* assistant(sid, u.id, dir)
            const before = yield* snapshot.track()
            if (!before) throw new Error("expected snapshot")
            yield* write(path.join(dir, file), next)
            const after = yield* snapshot.track()
            if (!after) throw new Error("expected snapshot")
            const patch = yield* snapshot.patch(before)
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-start",
              snapshot: before,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-finish",
              reason: "stop",
              snapshot: after,
              cost: 0,
              tokens,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
            return u.id
          })

          const first = yield* turn("a.txt", "a1")
          const second = yield* turn("b.txt", "b2")
          const third = yield* turn("c.txt", "c3")

          yield* revert.revert({
            sessionID: sid,
            messageID: first,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(first)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.revert({
            sessionID: sid,
            messageID: second,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(second)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.revert({
            sessionID: sid,
            messageID: third,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(third)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b2")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c0")

          yield* revert.unrevert({
            sessionID: sid,
          })
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b2")
          expect(yield* read(path.join(dir, "c.txt"))).toBe("c3")
        }),
      { git: true },
    ),
  )

  it.live(
    "restore same file in sequential order",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")

          const info = yield* session.create({})
          const sid = info.id

          const turn = Effect.fn("test.turnSame")(function* (next: string) {
            const u = yield* user(sid)
            yield* text(sid, u.id, `a.txt:${next}`)
            const a = yield* assistant(sid, u.id, dir)
            const before = yield* snapshot.track()
            if (!before) throw new Error("expected snapshot")
            yield* write(path.join(dir, "a.txt"), next)
            const after = yield* snapshot.track()
            if (!after) throw new Error("expected snapshot")
            const patch = yield* snapshot.patch(before)
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-start",
              snapshot: before,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "step-finish",
              reason: "stop",
              snapshot: after,
              cost: 0,
              tokens,
            })
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: a.id,
              sessionID: sid,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
            return u.id
          })

          const first = yield* turn("a1")
          const second = yield* turn("a2")
          const third = yield* turn("a3")
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a3")

          yield* revert.revert({
            sessionID: sid,
            messageID: first,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(first)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")

          yield* revert.revert({
            sessionID: sid,
            messageID: second,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(second)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")

          yield* revert.revert({
            sessionID: sid,
            messageID: third,
          })
          expect((yield* session.get(sid)).revert?.messageID).toBe(third)
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a2")

          yield* revert.unrevert({
            sessionID: sid,
          })
          expect((yield* session.get(sid)).revert).toBeUndefined()
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a3")
        }),
      { git: true },
    ),
  )

  it.live(
    "reverts a child session's file changes with its parent turn",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")

          const info = yield* session.create({})
          const sid = info.id
          const u = yield* user(sid)
          yield* text(sid, u.id, "spawn a subagent and edit b")

          const child = yield* session.create({ parentID: sid })
          const cu = yield* user(child.id)
          yield* text(child.id, cu.id, "edit a")
          const ca = yield* assistant(child.id, cu.id, dir)
          const beforeA = yield* snapshot.track()
          if (!beforeA) throw new Error("expected snapshot")
          yield* write(path.join(dir, "a.txt"), "a1")
          const patchA = yield* snapshot.patch(beforeA)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "patch",
            hash: patchA.hash,
            files: patchA.files,
          })

          const pa = yield* assistant(sid, u.id, dir)
          const beforeB = yield* snapshot.track()
          if (!beforeB) throw new Error("expected snapshot")
          yield* write(path.join(dir, "b.txt"), "b1")
          const patchB = yield* snapshot.patch(beforeB)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "patch",
            hash: patchB.hash,
            files: patchB.files,
          })

          yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          yield* revert.unrevert({ sessionID: sid })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b1")

          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "leaves a child created before the revert point untouched",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")

          const info = yield* session.create({})
          const sid = info.id

          const child = yield* session.create({ parentID: sid })
          const cu = yield* user(child.id)
          yield* text(child.id, cu.id, "edit a")
          const ca = yield* assistant(child.id, cu.id, dir)
          const beforeA = yield* snapshot.track()
          if (!beforeA) throw new Error("expected snapshot")
          yield* write(path.join(dir, "a.txt"), "a1")
          const patchA = yield* snapshot.patch(beforeA)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "patch",
            hash: patchA.hash,
            files: patchA.files,
          })

          const u = yield* userAt(sid, "msg_before_child_revert_point", child.time.created + 1)
          yield* text(sid, u.id, "edit b")
          const pa = yield* assistant(sid, u.id, dir)
          const beforeB = yield* snapshot.track()
          if (!beforeB) throw new Error("expected snapshot")
          yield* write(path.join(dir, "b.txt"), "b1")
          const patchB = yield* snapshot.patch(beforeB)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "patch",
            hash: patchB.hash,
            files: patchB.files,
          })

          yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "lists a child session's files in the revert diff",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")

          const info = yield* session.create({})
          const sid = info.id
          const u = yield* user(sid)
          yield* text(sid, u.id, "spawn a subagent and edit b")

          const child = yield* session.create({ parentID: sid })
          const cu = yield* user(child.id)
          yield* text(child.id, cu.id, "edit a")
          const ca = yield* assistant(child.id, cu.id, dir)
          const beforeA = yield* snapshot.track()
          if (!beforeA) throw new Error("expected snapshot")
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-start",
            snapshot: beforeA,
          })
          yield* write(path.join(dir, "a.txt"), "a1")
          const afterA = yield* snapshot.track()
          if (!afterA) throw new Error("expected snapshot")
          const patchA = yield* snapshot.patch(beforeA)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-finish",
            reason: "stop",
            snapshot: afterA,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "patch",
            hash: patchA.hash,
            files: patchA.files,
          })

          const pa = yield* assistant(sid, u.id, dir)
          const beforeB = yield* snapshot.track()
          if (!beforeB) throw new Error("expected snapshot")
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "step-start",
            snapshot: beforeB,
          })
          yield* write(path.join(dir, "b.txt"), "b1")
          const afterB = yield* snapshot.track()
          if (!afterB) throw new Error("expected snapshot")
          const patchB = yield* snapshot.patch(beforeB)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "step-finish",
            reason: "stop",
            snapshot: afterB,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "patch",
            hash: patchB.hash,
            files: patchB.files,
          })

          yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          const storage = yield* Storage.Service
          const diffs = yield* storage.read<Snapshot.FileDiff[]>(["session_diff", sid])
          const files = diffs.map((item) => item.file)
          expect(files).toContain("a.txt")
          expect(files).toContain("b.txt")

          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "includes a background child that finishes after the parent turn in the revert diff",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")
          const base = Date.now()
          const before = yield* snapshot.track()
          if (!before) throw new Error("expected snapshot")

          const info = yield* session.create({})
          const sid = info.id
          const u = yield* userAt(sid, "msg_bg_parent", base)
          yield* text(sid, u.id, "spawn a background subagent and edit b")

          // The child session is created inside the reverted range, but its
          // assistant message is created before the parent's last message.
          const child = yield* session.create({ parentID: sid })
          const cu = yield* userAt(child.id, "msg_bg_child_user", base + 5)
          yield* text(child.id, cu.id, "edit a")
          const ca = yield* assistant(child.id, cu.id, dir)
          yield* session.updateMessage({ ...ca, time: { created: base + 10, completed: base + 40 } })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-start",
            snapshot: before,
          })

          const pa = yield* assistant(sid, u.id, dir)
          yield* session.updateMessage({ ...pa, time: { created: base + 20, completed: base + 30 } })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "step-start",
            snapshot: before,
          })
          yield* write(path.join(dir, "b.txt"), "b1")
          const afterB = yield* snapshot.track()
          if (!afterB) throw new Error("expected snapshot")
          const patchB = yield* snapshot.patch(before)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "step-finish",
            reason: "stop",
            snapshot: afterB,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: pa.id,
            sessionID: sid,
            type: "patch",
            hash: patchB.hash,
            files: patchB.files,
          })

          // The child edits after the parent turn has already finished.
          yield* write(path.join(dir, "a.txt"), "a1")
          const afterA = yield* snapshot.track()
          if (!afterA) throw new Error("expected snapshot")
          const patchA = yield* snapshot.patch(before)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-finish",
            reason: "stop",
            snapshot: afterA,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "patch",
            hash: patchA.hash,
            files: patchA.files,
          })

          yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          const storage = yield* Storage.Service
          const diffs = yield* storage.read<Snapshot.FileDiff[]>(["session_diff", sid])
          const files = diffs.map((item) => item.file)
          expect(files).toContain("a.txt")
          expect(files).toContain("b.txt")

          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "rejects revert while a descendant turn inside the range is still running",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const run = yield* SessionRunState.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          const info = yield* session.create({})
          const sid = info.id
          const u = yield* user(sid)
          yield* text(sid, u.id, "spawn a child that edits a")

          const child = yield* session.create({ parentID: sid })
          const cu = yield* user(child.id)
          yield* text(child.id, cu.id, "edit a")

          // A descendant turn created inside the reverted range is still
          // running: its patch part does not exist, so restoring now would
          // leave its edit in the working tree. Revert must reject busy.
          const childMessages = yield* session.messages({ sessionID: child.id })
          const started = yield* Deferred.make<void>()
          const gate = yield* Deferred.make<void>()
          const fiber = yield* run
            .ensureRunning(
              child.id,
              "main",
              Effect.never,
              Effect.gen(function* () {
                yield* Deferred.succeed(started, undefined)
                yield* Deferred.await(gate)
                return childMessages[0]
              }),
            )
            .pipe(Effect.forkChild)
          yield* Deferred.await(started)

          const exit = yield* Effect.exit(revert.revert({ sessionID: sid, messageID: u.id }))
          expect(Exit.isFailure(exit)).toBe(true)

          yield* Deferred.succeed(gate, undefined)
          yield* Fiber.join(fiber)
          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "rejects unrevert while a descendant turn inside the reverted range is still running",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const run = yield* SessionRunState.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          const info = yield* session.create({})
          const sid = info.id
          const u = yield* user(sid)
          yield* text(sid, u.id, "spawn a child that edits a")

          const child = yield* session.create({ parentID: sid })
          const cu = yield* user(child.id)
          yield* text(child.id, cu.id, "edit a")

          // Establish the reverted state first, while the child is idle.
          const reverted = yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(reverted.revert).toBeDefined()

          // A descendant turn inside the reverted range is still running: its
          // patch part does not exist yet, so unreverting now would restore the
          // snapshot underneath a live write. Unrevert must reject busy.
          const childMessages = yield* session.messages({ sessionID: child.id })
          const started = yield* Deferred.make<void>()
          const gate = yield* Deferred.make<void>()
          const fiber = yield* run
            .ensureRunning(
              child.id,
              "main",
              Effect.never,
              Effect.gen(function* () {
                yield* Deferred.succeed(started, undefined)
                yield* Deferred.await(gate)
                return childMessages[0]
              }),
            )
            .pipe(Effect.forkChild)
          yield* Deferred.await(started)

          const exit = yield* Effect.exit(revert.unrevert({ sessionID: sid }))
          expect(Exit.isFailure(exit)).toBe(true)

          yield* Deferred.succeed(gate, undefined)
          yield* Fiber.join(fiber)
          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "reverts and unreverts patches from every agent slice",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const snapshot = yield* Snapshot.Service

          yield* write(path.join(dir, "a.txt"), "a0")
          yield* write(path.join(dir, "b.txt"), "b0")
          const before = yield* snapshot.track()
          if (!before) throw new Error("expected snapshot")

          const info = yield* session.create({})
          const sid = info.id
          const u = yield* user(sid)
          yield* text(sid, u.id, "main turn")
          const a = yield* assistant(sid, u.id, dir)
          yield* write(path.join(dir, "a.txt"), "a1")
          const afterA = yield* snapshot.track()
          if (!afterA) throw new Error("expected snapshot")
          const patchA = yield* snapshot.patch(before)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: a.id,
            sessionID: sid,
            type: "step-start",
            snapshot: before,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: a.id,
            sessionID: sid,
            type: "step-finish",
            reason: "stop",
            snapshot: afterA,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: a.id,
            sessionID: sid,
            type: "patch",
            hash: patchA.hash,
            files: patchA.files,
          })

          const child = yield* session.create({ parentID: sid })
          const cu = yield* userSlice(child.id, "general", "general-1")
          yield* text(child.id, cu.id, "supervisor turn")
          const ca = yield* assistantSlice(child.id, cu.id, dir, "general", "general-1")
          yield* write(path.join(dir, "b.txt"), "b1")
          const afterB = yield* snapshot.track()
          if (!afterB) throw new Error("expected snapshot")
          const patchB = yield* snapshot.patch(before)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-start",
            snapshot: before,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "step-finish",
            reason: "stop",
            snapshot: afterB,
            cost: 0,
            tokens,
          })
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID: ca.id,
            sessionID: child.id,
            type: "patch",
            hash: patchB.hash,
            files: patchB.files,
          })

          yield* revert.revert({ sessionID: sid, messageID: u.id })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a0")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b0")

          yield* revert.unrevert({ sessionID: sid })
          expect(yield* read(path.join(dir, "a.txt"))).toBe("a1")
          expect(yield* read(path.join(dir, "b.txt"))).toBe("b1")
          yield* session.remove(sid)
        }),
      { git: true },
    ),
  )

  it.live(
    "cleanup removes supervisor-slice messages after the revert point",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const info = yield* session.create({})
          const sid = info.id
          const main = yield* user(sid)
          yield* text(sid, main.id, "main")
          const sup = yield* userSlice(sid, "general", "general-1")
          yield* text(sid, sup.id, "supervisor")
          const supAssistant = yield* assistantSlice(sid, sup.id, "/", "general", "general-1")
          yield* text(sid, supAssistant.id, "supervisor reply")

          yield* session.setRevert({
            sessionID: sid,
            revert: { messageID: sup.id },
            summary: { additions: 0, deletions: 0, files: 0 },
          })
          const state = yield* session.get(sid)
          yield* revert.cleanup(state)

          const ids = (yield* session.messages({ sessionID: sid, agentID: "*" })).map((m) => m.info.id)
          expect(ids).toContain(main.id)
          expect(ids).not.toContain(sup.id)
          expect(ids).not.toContain(supAssistant.id)
          expect((yield* session.get(sid)).revert).toBeUndefined()
        }),
      { git: true },
    ),
  )
})
