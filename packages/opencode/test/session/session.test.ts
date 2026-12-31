import { describe, expect } from "bun:test"
import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2 } from "@opencode-ai/core/event"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Deferred, Effect, Exit, Layer } from "effect"
import { Session as SessionNs } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { GlobalBus } from "@/bus/global"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      SessionNs.node,
      EventV2Bridge.node,
      SessionProjector.node,
      CrossSpawnSpawner.node,
      InstanceStore.node,
    ]),
    [
      [RuntimeFlags.node, RuntimeFlags.layer({ experimentalWorkspaces: false })],
      [
        InstanceBootstrap.node,
        Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void })),
      ],
    ],
  ),
)

const awaitDeferred = <T>(deferred: Deferred.Deferred<T>, message: string) =>
  Effect.race(
    Deferred.await(deferred),
    Effect.sleep("2 seconds").pipe(Effect.flatMap(() => Effect.fail(new Error(message)))),
  )

const remove = (id: SessionID) => SessionNs.use.remove(id)

describe("session.created event", () => {
  it.instance("should emit session.created event when session is created", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const events = yield* EventV2Bridge.Service
      const received = yield* Deferred.make<SessionNs.Info>()

      const unsub = yield* events.listen((event) => {
        if (event.type === SessionNs.Event.Created.type)
          Deferred.doneUnsafe(
            received,
            Effect.succeed((event.data as typeof SessionNs.Event.Created.data.Type).info as SessionNs.Info),
          )
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsub)

      const info = yield* session.create({})
      const receivedInfo = yield* awaitDeferred(received, "timed out waiting for session.created")

      expect(receivedInfo.id).toBe(info.id)
      expect(receivedInfo.projectID).toBe(info.projectID)
      expect(receivedInfo.directory).toBe(info.directory)
      expect(receivedInfo.path).toBe(info.path)
      expect(receivedInfo.title).toBe(info.title)

      yield* session.remove(info.id)
    }),
  )

  it.instance("session.created event should be emitted before session.updated", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const source = yield* EventV2Bridge.Service
      const events: string[] = []
      const received = yield* Deferred.make<string[]>()
      const push = (event: string) => {
        events.push(event)
        if (events.includes("created") && events.includes("updated")) {
          Deferred.doneUnsafe(received, Effect.succeed(events))
        }
      }

      const unsubscribe = yield* source.listen((event) => {
        if (event.type === SessionNs.Event.Created.type) push("created")
        if (event.type === SessionNs.Event.Updated.type) push("updated")
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      const info = yield* session.create({})
      yield* session.setTitle({ sessionID: info.id, title: "updated" })
      const receivedEvents = yield* awaitDeferred(received, "timed out waiting for session created/updated events")

      expect(receivedEvents).toContain("created")
      expect(receivedEvents).toContain("updated")
      expect(receivedEvents.indexOf("created")).toBeLessThan(receivedEvents.indexOf("updated"))

      yield* session.remove(info.id)
    }),
  )

  it.instance("emits legacy global sync payload", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const received = yield* Deferred.make<{ syncEvent: EventV2.SerializedEvent }>()
      const listener = (event: { payload: { type?: string; syncEvent?: EventV2.SerializedEvent } }) => {
        if (event.payload.type === "sync" && event.payload.syncEvent)
          Deferred.doneUnsafe(received, Effect.succeed({ syncEvent: event.payload.syncEvent }))
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))

      const info = yield* session.create({})
      const event = yield* awaitDeferred(received, "timed out waiting for legacy global sync event")

      expect(event.syncEvent).toMatchObject({
        type: EventV2.versionedType(SessionNs.Event.Created.type, 1),
        seq: 0,
        aggregateID: info.id,
        data: { sessionID: info.id },
      })

      yield* session.remove(info.id)
    }),
  )
})

describe("step-finish token propagation via event", () => {
  it.instance(
    "non-zero tokens propagate through PartUpdated event",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})

        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)

        // Event subscribers receive readonly Schema.Type payloads; `SessionV1.Part`
        // is the mutable domain type. Cast bridges the two — safe because the
        // test only reads the value afterwards.
        const received = yield* Deferred.make<SessionV1.Part>()
        const unsub = yield* events.listen((event) => {
          if (event.type === MessageV2.Event.PartUpdated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof MessageV2.Event.PartUpdated.data.Type).part as SessionV1.Part),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        const tokens = {
          total: 1500,
          input: 500,
          output: 800,
          reasoning: 200,
          cache: { read: 100, write: 50 },
        }

        const partInput = {
          id: PartID.ascending(),
          messageID,
          sessionID: info.id,
          type: "step-finish" as const,
          reason: "stop",
          cost: 0.005,
          tokens,
        }

        yield* session.updatePart(partInput)
        const receivedPart = yield* awaitDeferred(received, "timed out waiting for message.part.updated")

        expect(receivedPart.type).toBe("step-finish")
        const finish = receivedPart as SessionV1.StepFinishPart
        expect(finish.tokens.input).toBe(500)
        expect(finish.tokens.output).toBe(800)
        expect(finish.tokens.reasoning).toBe(200)
        expect(finish.tokens.total).toBe(1500)
        expect(finish.tokens.cache.read).toBe(100)
        expect(finish.tokens.cache.write).toBe(50)
        expect(finish.cost).toBe(0.005)
        expect(receivedPart).not.toBe(partInput)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )
})

// Hordecode: the projector applies a part's usage to the session row without
// publishing session.updated, so the TUI footer and sidebar read a cost that is
// one turn behind. These pin the event that keeps them in sync (r6 A2).
describe("session cost display sync", () => {
  const tokens = {
    total: 100,
    input: 40,
    output: 50,
    reasoning: 10,
    cache: { read: 5, write: 5 },
  }

  it.instance(
    "publishes session.updated with the projected cost after a step-finish part",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})
        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)

        const received = yield* Deferred.make<number>()
        const unsub = yield* events.listen((event) => {
          if (event.type === SessionNs.Event.Updated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof SessionNs.Event.Updated.data.Type).info.cost as number),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        yield* session.updatePart({
          id: PartID.ascending(),
          messageID,
          sessionID: info.id,
          type: "step-finish",
          reason: "stop",
          cost: 0.005,
          tokens,
        })

        const shown = yield* awaitDeferred(received, "timed out waiting for session.updated after step-finish")
        const stored = yield* session.get(info.id)
        expect(stored.cost).toBeCloseTo(0.005, 6)
        expect(shown).toBeCloseTo(stored.cost ?? 0, 6)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )

  it.instance(
    "publishes session.updated with the projected cost after an advisor part",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})
        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)

        const received = yield* Deferred.make<number>()
        const unsub = yield* events.listen((event) => {
          if (event.type === SessionNs.Event.Updated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof SessionNs.Event.Updated.data.Type).info.cost as number),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        yield* session.updatePart({
          id: PartID.ascending(),
          messageID,
          sessionID: info.id,
          type: "text",
          text: "advisor note",
          time: { start: Date.now() },
          metadata: { advisor: { usage: { cost: 0.0123, tokens } } },
        } as unknown as SessionV1.Part)

        const shown = yield* awaitDeferred(received, "timed out waiting for session.updated after an advisor part")
        const stored = yield* session.get(info.id)
        expect(stored.cost).toBeCloseTo(0.0123, 6)
        expect(shown).toBeCloseTo(stored.cost ?? 0, 6)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )

  // Hordecode: r7 A2b -- removals (undo/delete) subtract usage too, so the
  // displayed total must drop without waiting for another prompt.
  it.instance(
    "publishes session.updated after a priced message is removed",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})
        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID,
          sessionID: info.id,
          type: "step-finish",
          reason: "stop",
          cost: 0.03,
          tokens,
        })
        expect((yield* session.get(info.id)).cost).toBeCloseTo(0.03, 6)

        const received = yield* Deferred.make<number>()
        const unsub = yield* events.listen((event) => {
          if (event.type === SessionNs.Event.Updated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof SessionNs.Event.Updated.data.Type).info.cost as number),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        yield* session.removeMessage({ sessionID: info.id, messageID })

        const shown = yield* awaitDeferred(received, "timed out waiting for session.updated after removeMessage")
        const stored = yield* session.get(info.id)
        expect(stored.cost ?? 0).toBeCloseTo(0, 6)
        expect(shown).toBeCloseTo(stored.cost ?? 0, 6)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )

  it.instance(
    "publishes session.updated after a priced part is removed",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})
        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)
        const partID = PartID.ascending()
        yield* session.updatePart({
          id: partID,
          messageID,
          sessionID: info.id,
          type: "text",
          text: "advisor note",
          time: { start: Date.now() },
          metadata: { advisor: { usage: { cost: 0.02, tokens } } },
        } as unknown as SessionV1.Part)
        expect((yield* session.get(info.id)).cost).toBeCloseTo(0.02, 6)

        const received = yield* Deferred.make<number>()
        const unsub = yield* events.listen((event) => {
          if (event.type === SessionNs.Event.Updated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof SessionNs.Event.Updated.data.Type).info.cost as number),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        yield* session.removePart({ sessionID: info.id, messageID, partID })

        const shown = yield* awaitDeferred(received, "timed out waiting for session.updated after removePart")
        const stored = yield* session.get(info.id)
        expect(stored.cost ?? 0).toBeCloseTo(0, 6)
        expect(shown).toBeCloseTo(stored.cost ?? 0, 6)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )
})

describe("Session", () => {
  it.live("remove works without an instance", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const dir = yield* tmpdirScoped({ git: true })
      const info = yield* provideInstance(dir)(session.create({ title: "remove-without-instance" }))

      const removeExit = yield* remove(info.id).pipe(Effect.exit)
      expect(Exit.isSuccess(removeExit)).toBe(true)

      const getExit = yield* session.get(info.id).pipe(Effect.exit)
      expect(Exit.isFailure(getExit)).toBe(true)
    }),
  )

  it.instance("persists metadata and copies it on fork by default", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const meta = { source: "sdk", trace: { id: "abc" } }
      const created = yield* Effect.acquireRelease(session.create({ title: "with-meta", metadata: meta }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const saved = yield* session.get(created.id)
      const fork = yield* Effect.acquireRelease(session.fork({ sessionID: created.id }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )

      expect(saved.metadata).toEqual(meta)
      expect(fork.metadata).toEqual(meta)
      expect(fork.metadata).not.toBe(meta)
    }),
  )

  it.instance("forks the chronological prefix across mixed message ID ordering", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({}), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const ids = ["msg_z9-before", "msg_z1-before-wrap", "msg_a0-after-wrap", "msg_a1-after"]
      for (const [index, id] of ids.entries()) {
        yield* session.updateMessage({
          id: MessageID.make(id),
          sessionID: created.id,
          role: "user",
          time: { created: index + 1 },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
        } as SessionV1.User)
      }

      const beforeWrap = yield* Effect.acquireRelease(
        session.fork({ sessionID: created.id, messageID: MessageID.make(ids[1]!) }),
        (info) => session.remove(info.id).pipe(Effect.ignore),
      )
      const afterWrap = yield* Effect.acquireRelease(
        session.fork({ sessionID: created.id, messageID: MessageID.make(ids[2]!) }),
        (info) => session.remove(info.id).pipe(Effect.ignore),
      )

      expect((yield* session.messages({ sessionID: beforeWrap.id })).map((msg) => msg.info.time.created)).toEqual([1])
      expect((yield* session.messages({ sessionID: afterWrap.id })).map((msg) => msg.info.time.created)).toEqual([1, 2])
    }),
  )

  it.instance("forks a conversation with its subagent sessions", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({ title: "fork-tree" }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const child = yield* session.create({ parentID: created.id, title: "explore (@explore subagent)" })
      const grandchild = yield* session.create({ parentID: child.id, title: "go-dev (@go-dev subagent)" })

      const writeUserText = (sessionID: SessionID, text: string, agentID?: string) =>
        Effect.gen(function* () {
          const messageID = MessageID.ascending()
          yield* session.updateMessage({
            id: messageID,
            sessionID,
            role: "user",
            time: { created: Date.now() },
            agent: "user",
            ...(agentID ? { agentID } : {}),
            model: { providerID: "test", modelID: "test" },
          } as SessionV1.User)
          yield* session.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID,
            type: "text",
            text,
            time: { start: Date.now() },
          } as unknown as SessionV1.Part)
        })

      yield* writeUserText(child.id, "child work")
      yield* writeUserText(child.id, "supervisor child work", "general-1")
      yield* writeUserText(grandchild.id, "grandchild work")

      const messageID = MessageID.ascending()
      yield* session.updateMessage({
        id: messageID,
        sessionID: created.id,
        role: "user",
        time: { created: Date.now() },
        agent: "user",
        model: { providerID: "test", modelID: "test" },
      } as SessionV1.User)
      yield* session.updatePart({
        id: PartID.ascending(),
        messageID,
        sessionID: created.id,
        type: "tool",
        callID: "call_spawn",
        tool: "task",
        state: {
          status: "completed",
          input: { description: "explore" },
          output: "subagent finished",
          title: "Spawned explore",
          metadata: { sessionId: child.id, sessionID: child.id, supervisorId: child.id, supervisorID: child.id },
          time: { start: Date.now(), end: Date.now() },
        },
      } as unknown as SessionV1.Part)

      yield* writeUserText(created.id, "parent supervisor work", "general-1")

      // The fork point must be strictly later than the child sessions.
      yield* Effect.sleep("5 millis")
      const forkPoint = MessageID.ascending()
      yield* session.updateMessage({
        id: forkPoint,
        sessionID: created.id,
        role: "user",
        time: { created: Date.now() },
        agent: "user",
        model: { providerID: "test", modelID: "test" },
      } as SessionV1.User)
      const late = yield* session.create({ parentID: created.id, title: "late (@late subagent)" })

      const forked = yield* Effect.acquireRelease(session.fork({ sessionID: created.id, messageID: forkPoint }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )

      const forkChildren = yield* session.children(forked.id)
      expect(forkChildren.map((info) => info.title)).toEqual(["explore (@explore subagent)"])
      const clonedChild = forkChildren[0]!
      expect(clonedChild.id).not.toBe(child.id)
      expect(clonedChild.parentID).toBe(forked.id)

      const clonedGrandchildren = yield* session.children(clonedChild.id)
      expect(clonedGrandchildren.map((info) => info.title)).toEqual(["go-dev (@go-dev subagent)"])
      const clonedGrandchild = clonedGrandchildren[0]!
      expect(clonedGrandchild.id).not.toBe(grandchild.id)
      expect(clonedGrandchild.parentID).toBe(clonedChild.id)

      expect((yield* session.messages({ sessionID: clonedChild.id })).map((msg) => msg.info.role)).toEqual(["user"])
      const clonedChildAll = yield* session.messages({ sessionID: clonedChild.id, agentID: "*" })
      expect([...new Set(clonedChildAll.map((msg) => msg.info.agentID ?? "main"))].sort()).toEqual([
        "general-1",
        "main",
      ])
      expect(
        clonedChildAll.some((msg) =>
          msg.parts.some((part) => part.type === "text" && part.text === "supervisor child work"),
        ),
      ).toBe(true)
      expect((yield* session.messages({ sessionID: clonedGrandchild.id })).map((msg) => msg.info.role)).toEqual([
        "user",
      ])

      const forkedTool = (yield* session.messages({ sessionID: forked.id }))
        .flatMap((msg) => msg.parts)
        .find((part) => part.type === "tool")
      expect(forkedTool?.type).toBe("tool")
      const forkedAll = yield* session.messages({ sessionID: forked.id, agentID: "*" })
      expect(forkedAll.some((msg) => msg.info.agentID === "general-1")).toBe(true)
      const metadata =
        forkedTool?.type === "tool" && forkedTool.state.status === "completed" ? forkedTool.state.metadata : {}
      expect(metadata.sessionId).toBe(clonedChild.id)
      expect(metadata.sessionID).toBe(clonedChild.id)
      expect(metadata.supervisorId).toBe(clonedChild.id)
      expect(metadata.supervisorID).toBe(clonedChild.id)

      expect((yield* session.children(created.id)).map((info) => info.id).sort()).toEqual([child.id, late.id].sort())
      expect((yield* session.messages({ sessionID: child.id })).length).toBe(1)
      expect((yield* session.messages({ sessionID: grandchild.id })).length).toBe(1)
    }),
  )

  it.instance("omits metadata when not provided", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({ title: "empty-meta" }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const saved = yield* session.get(created.id)

      expect(created.metadata).toBeUndefined()
      expect(saved.metadata).toBeUndefined()
    }),
  )
})

describe("harness mapping inheritance", () => {
  it.instance("a child session created under a harness session inherits the harness environment", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const parent = yield* session.create({})
      HarnessEnv.set(parent.id, { HORDECODE_HARNESS_DOCS: "/abs/docs", HORDECODE_HARNESS_EVIDENCE: "/abs/ev" })
      const child = yield* session.create({ parentID: parent.id })
      const stranger = yield* session.create({})
      expect(HarnessEnv.get(child.id)).toEqual({ HORDECODE_HARNESS_DOCS: "/abs/docs", HORDECODE_HARNESS_EVIDENCE: "/abs/ev" })
      expect(HarnessEnv.get(stranger.id)).toBeUndefined()
    }),
  )

  it.instance("deleting a session clears its harness mapping", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* session.create({})
      HarnessEnv.set(info.id, { HORDECODE_HARNESS_DOCS: "/abs/docs", HORDECODE_HARNESS_EVIDENCE: "/abs/ev" })
      yield* session.remove(info.id)
      expect(HarnessEnv.get(info.id)).toBeUndefined()
    }),
  )
})

describe("session create with a caller-supplied id", () => {
  it.instance("round-trips the supplied id", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const id = SessionID.make("ses_supplied_id_round_trip")
      const created = yield* Effect.acquireRelease(session.create({ id, title: "supplied" }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )

      expect(created.id).toBe(id)
      const saved = yield* session.get(id)
      expect(saved.id).toBe(id)
    }),
  )

  it.instance("rejects a duplicate supplied id with SessionIDConflict", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const id = SessionID.make("ses_duplicate_id_collision")
      yield* Effect.acquireRelease(session.create({ id }), (info) => session.remove(info.id).pipe(Effect.ignore))

      const conflict = yield* session.create({ id }).pipe(Effect.flip)

      expect(conflict._tag).toBe("SessionIDConflict")
      expect(conflict.sessionID).toBe(id)
    }),
  )
})

describe("session fork provenance through the event path", () => {
  it.instance("contextFrom and contextWatermark reach the session row", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const parent = yield* session.create({})
      const watermark = MessageID.ascending()
      const child = yield* session.create({ parentID: parent.id, contextFrom: parent.id, contextWatermark: watermark })
      const stored = yield* session.get(child.id)
      expect(stored.contextFrom).toBe(parent.id)
      expect(stored.contextWatermark).toBe(watermark)
    }),
  )
})
