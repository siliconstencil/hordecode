import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Global } from "@opencode-ai/global"
import { Goal } from "../goal"
import { SessionID, MessageID } from "../schema"
import type { MessageV2 } from "../message-v2"
import * as Session from "../session"
import { Storage } from "../../storage"
import { Bus } from "@opencode-ai/bus"

// runGate (Goal.runGate) is the real stop-condition gate wired into opencode/src/session/prompt.ts
// and core/src/session/prompt.ts (both "continue the loop" sites). No existing test drives it: the
// only coverage before this file was the state machine (goal.test.ts: set/get/clear/bumpReact) and
// the Verdict zod schema. This file drives the real Goal.layer (its persisted goal state, its bus
// publication and its MAX_GOAL_REACT cap) against a fake judge model and a fake Session, so
// runGate's branches are exercised for real rather than asserted on a hand-rolled fake service.

// Goal state is persisted through the Storage service, which writes under Global.Path.data.
// Isolate it so the suite never touches the real data directory.
const originalData = Global.Path.data
const isolatedData = path.join(
  os.tmpdir(),
  `hordecode-goal-gate-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
)
beforeAll(() => {
  Global.Path.data = isolatedData
})

afterAll(async () => {
  Global.Path.data = originalData
  await fs.rm(isolatedData, { recursive: true, force: true })
})

const ses = SessionID.make("ses_goal_gate")

type Behavior = () => { ok: boolean; impossible?: boolean; reason: string }

// The caller supplies the judge (opencode session/goal-judge.ts); its own request is tested there.
let behavior: Behavior
const judge = () => Effect.sync(() => ({ verdict: behavior() }))

type SessionCall =
  | { kind: "updateMessage"; msg: unknown }
  | { kind: "updatePart"; part: unknown }

function fakeSessionLayer(calls: SessionCall[]) {
  return Layer.succeed(
    Session.Service,
    Session.Service.of({
      updateMessage: (msg: unknown) =>
        Effect.sync(() => {
          calls.push({ kind: "updateMessage", msg })
          return { ...(msg as object), id: (msg as { id?: string }).id ?? MessageID.ascending() } as never
        }),
      updatePart: (part: unknown) =>
        Effect.sync(() => {
          calls.push({ kind: "updatePart", part })
          return part as never
        }),
    } as unknown as Session.Interface),
  )
}

// Outside the layer, as a file on disk is: a rebuilt layer must find what the earlier one wrote.
const rows = new Map<string, unknown>()
function memoryStorage() {
  return Layer.succeed(
    Storage.Service,
    Storage.Service.of({
      read: <T>(key: string[]) =>
        rows.has(key.join("/")) ? Effect.succeed(rows.get(key.join("/")) as T) : Effect.fail(new Error("missing")),
      write: (key, content) => Effect.sync(() => void rows.set(key.join("/"), content)),
      remove: (key) => Effect.sync(() => void rows.delete(key.join("/"))),
    }),
  )
}

function layerFor(calls: SessionCall[]) {
  // Goal.runGate (unlike Goal.layer's own methods) is a standalone Effect.fn that requires
  // Session.Service and Bus.Service directly from the ambient context at call time, not just at
  // Goal.layer's build time. Layer.provide() satisfies a dependency but hides its services from the
  // layer downstream (effect/Layer.js: provide uses an "identity" merge, keeping only self's output);
  // Bus.layer must be provideMerge'd (or merged as a sibling) so Bus.Service stays visible to runGate.
  return Layer.mergeAll(Goal.layer, fakeSessionLayer(calls)).pipe(
    Layer.provide(memoryStorage()),
    Layer.provideMerge(Bus.layer),
  )
}

const user = (): MessageV2.User =>
  ({
    id: MessageID.ascending(),
    sessionID: ses,
    role: "user",
    time: { created: Date.now() },
    agent: "build",
    model: { providerID: "test" as never, modelID: "ignored" as never },
  }) as unknown as MessageV2.User

const run = <A, R>(
  next: Behavior,
  calls: SessionCall[],
  effect: (goal: Goal.Interface) => Effect.Effect<A, never, R>,
): Promise<A> => {
  behavior = next
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        return yield* effect(goal)
      }).pipe(Effect.provide(layerFor(calls) as Layer.Layer<R | Goal.Service>)),
    ),
  )
}

describe("Goal.runGate (real Goal.layer, fake judge model, fake Session)", () => {
  test("no active goal: returns false, never calls the judge", async () => {
    let judgeCalls = 0
    const calls: SessionCall[] = []
    const stop = await run(
      () => {
        judgeCalls++
        return { ok: true, reason: "unused" }
      },
      calls,
      (goal) =>
        Goal.runGate({ sessionID: ses, lastUser: user(), judge }),
    )
    expect(stop).toBe(false)
    expect(judgeCalls).toBe(0)
    expect(calls).toHaveLength(0)
  })

  test("goal satisfied: judge returns ok=true, the gate allows the stop and clears the goal", async () => {
    const calls: SessionCall[] = []
    const result = await run(
      () => ({ ok: true, reason: "the tests are green, as the transcript shows" }),
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "make the tests pass")
          const stop = yield* Goal.runGate({ sessionID: ses, lastUser: user(), judge })
          const after = yield* goal.get(ses)
          return { stop, after }
        }),
    )
    expect(result.stop).toBe(false)
    expect(result.after).toBeUndefined()
    // ok=true never injects a reentry message.
    expect(calls).toHaveLength(0)
  })

  test("goal impossible: the gate allows the stop and clears the goal, same as satisfied", async () => {
    const calls: SessionCall[] = []
    const result = await run(
      () => ({ ok: false, impossible: true, reason: "the task needs a resource this session does not have" }),
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "do the impossible")
          const stop = yield* Goal.runGate({ sessionID: ses, lastUser: user(), judge })
          return { stop, after: yield* goal.get(ses) }
        }),
    )
    expect(result.stop).toBe(false)
    expect(result.after).toBeUndefined()
  })

  test("goal not satisfied: the gate injects a reentry user message carrying the judge's reason and signals continue", async () => {
    const calls: SessionCall[] = []
    const result = await run(
      () => ({ ok: false, reason: "the failing test test/foo.test.ts was not re-run after the fix" }),
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "make test/foo.test.ts pass")
          const stop = yield* Goal.runGate({ sessionID: ses, lastUser: user(), judge })
          return { stop, after: yield* goal.get(ses) }
        }),
    )
    expect(result.stop).toBe(true)
    expect(result.after?.react).toBe(1)
    const parts = calls.filter((c) => c.kind === "updatePart").map((c) => (c as { part: { text?: string } }).part)
    expect(parts.some((p) => p.text?.includes("the failing test test/foo.test.ts was not re-run after the fix"))).toBe(
      true,
    )
    const messages = calls.filter((c) => c.kind === "updateMessage").map((c) => (c as { msg: { role?: string } }).msg)
    expect(messages.some((m) => m.role === "user")).toBe(true)
  })

  // Without a verdict nothing is known about the goal: the user is not trapped in the turn, and keeps the goal.
  test("judge failure: the gate allows the stop and keeps the goal", async () => {
    const calls: SessionCall[] = []
    const result = await run(
      () => {
        throw new Error("judge provider down")
      },
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "anything")
          const stop = yield* Goal.runGate({ sessionID: ses, lastUser: user(), judge })
          return { stop, after: yield* goal.get(ses) }
        }),
    )
    expect(result.stop).toBe(false)
    expect(result.after).toEqual({ condition: "anything", react: 0 })
    expect(calls).toHaveLength(0)
  })

  test("a goal cleared during the check does not come back", async () => {
    const calls: SessionCall[] = []
    const result = await run(() => ({ ok: false, reason: "not yet" }), calls, (goal) =>
      Effect.gen(function* () {
        yield* goal.set(ses, "old")
        const stop = yield* Goal.runGate({
          sessionID: ses,
          lastUser: user(),
          judge: () => goal.clear(ses).pipe(Effect.andThen(judge())),
        })
        return { stop, after: yield* goal.get(ses) }
      }),
    )
    expect(result).toEqual({ stop: false, after: undefined })
    expect(calls).toHaveLength(0)
  })

  test("a verdict for the old goal does not touch the goal set during the check", async () => {
    const calls: SessionCall[] = []
    const result = await run(() => ({ ok: true, reason: "the old goal is met" }), calls, (goal) =>
      Effect.gen(function* () {
        yield* goal.set(ses, "old")
        const stop = yield* Goal.runGate({
          sessionID: ses,
          lastUser: user(),
          judge: () => goal.set(ses, "new").pipe(Effect.andThen(judge())),
        })
        return { stop, after: yield* goal.get(ses) }
      }),
    )
    expect(result).toEqual({ stop: false, after: { condition: "new", react: 0 } })
  })

  test("no user model on the turn: returns false without calling the judge (runGate's own early-out)", async () => {
    let judgeCalls = 0
    const calls: SessionCall[] = []
    const noModelUser = { ...user(), model: undefined } as unknown as MessageV2.User
    const result = await run(
      () => {
        judgeCalls++
        return { ok: false, reason: "unused" }
      },
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "anything")
          const stop = yield* Goal.runGate({ sessionID: ses, lastUser: noModelUser, judge })
          return { stop, after: yield* goal.get(ses) }
        }),
    )
    expect(result.stop).toBe(false)
    expect(judgeCalls).toBe(0)
    // The goal is left active (only "satisfied"/"impossible"/cap-exceeded clear it); same session,
    // next turn with a model, picks the gate up again.
    expect(result.after?.condition).toBe("anything")
  })

  test("a subagent turn (agentID set, not main) never gates: runGate's agentID check", async () => {
    let judgeCalls = 0
    const calls: SessionCall[] = []
    const stop = await run(
      () => {
        judgeCalls++
        return { ok: false, reason: "unused" }
      },
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "anything")
          return yield* Goal.runGate({
            sessionID: ses,
            lastUser: user(),
            judge,
            agentID: "worker",
          })
        }),
    )
    expect(stop).toBe(false)
    expect(judgeCalls).toBe(0)
  })

  test(`MAX_GOAL_REACT cap: after ${Goal.MAX_GOAL_REACT} not-satisfied reentries, the next stop is allowed and the goal is cleared`, async () => {
    const calls: SessionCall[] = []
    const result = await run(
      () => ({ ok: false, reason: "still missing" }),
      calls,
      (goal) =>
        Effect.gen(function* () {
          yield* goal.set(ses, "a goal that is never satisfied")
          const stops: boolean[] = []
          for (let i = 0; i < Goal.MAX_GOAL_REACT + 1; i++) {
            stops.push(
              yield* Goal.runGate({ sessionID: ses, lastUser: user(), judge }),
            )
          }
          return { stops, after: yield* goal.get(ses) }
        }),
    )
    // The first Goal.MAX_GOAL_REACT calls re-enter (true); the one after the cap allows the stop (false).
    expect(result.stops.slice(0, Goal.MAX_GOAL_REACT)).toEqual(Array(Goal.MAX_GOAL_REACT).fill(true))
    expect(result.stops[Goal.MAX_GOAL_REACT]).toBe(false)
    expect(result.after).toBeUndefined()
  })
})

describe("Goal state survives a service layer rebuild (persisted through Storage)", () => {
  // "Restart" = a brand new build of Goal.layer. Goal state is persisted through the Storage service
  // (core/src/session/goal.ts writes ["session_goal", sessionID] under Global.Path.data), so a fresh
  // build of the layer reads the stored goal back. This has to be two genuinely separate top-level
  // Effect.runPromise calls, not two nested Effect.provide calls under one: Effect memoizes a layer's
  // build by its object identity within a single run (so that a diamond dependency is built once), so
  // nesting two Effect.provide(layerFor(...)) calls under one Effect.runPromise -- even with "fresh"
  // closures for the other services -- shares the same Goal.Service instance, because Goal.layer itself
  // is still the same module-level reference both times.
  test("a goal set under one build of Goal.layer is visible to a fresh build of the same layer", async () => {
    const calls: SessionCall[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const goal = yield* Goal.Service
          yield* goal.set(ses, "persist me")
          expect(yield* goal.get(ses)).toBeDefined()
        }).pipe(Effect.provide(layerFor(calls))),
      ),
    )
    // A second, wholly separate top-level run: a different process lifetime in all but name.
    const afterRestart = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const goal2 = yield* Goal.Service
          return yield* goal2.get(ses)
        }).pipe(Effect.provide(layerFor(calls))),
      ),
    )
    expect(afterRestart).toEqual({ condition: "persist me", react: 0 })
  })
})
