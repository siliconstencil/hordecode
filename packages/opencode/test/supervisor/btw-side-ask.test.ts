// BTW: behavior of the side-question engine that backs `/btw`, the palette
// command and POST /session/{id}/ask. Reference: MiMo 0.1.16
// packages/opencode/src/tool/session.ts (forkQuery) and the /btw surface.
import { describe, expect } from "bun:test"
import { Deferred, Effect } from "effect"
import { prefixCaptureRef } from "@opencode-ai/core/session/prefix-capture-ref"
import type { AgentOutcome, Interface as SupervisorInterface } from "@opencode-ai/supervisor/spawn"
import { Session } from "@/session/session"
import { Provider } from "@/provider/provider"
import { forkQuery } from "@/tool/session"
import { allowAll, it } from "./r6-harness"
import { seed, useConfig } from "./r6-ask-helpers"

type SpawnInput = Parameters<SupervisorInterface["spawn"]>[0]

function supervisor(inputs: SpawnInput[], answer = "SIDE-ANSWER"): SupervisorInterface {
  return {
    spawn: (input: SpawnInput) =>
      Effect.gen(function* () {
        inputs.push(input)
        const outcome = yield* Deferred.make<AgentOutcome>()
        yield* Deferred.succeed(outcome, { status: "success", finalText: answer })
        return { supervisorID: `ask-${inputs.length}`, sessionID: input.sessionID, outcome }
      }),
    cancel: () => Effect.void,
    getForkContext: () => Effect.succeed(undefined),
  }
}

const withPrefixCapture = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const saved = prefixCaptureRef.current
    prefixCaptureRef.current = () =>
      Effect.succeed({ system: [], tools: {}, inheritedMessages: [], parentPermission: [] })
    try {
      return yield* effect
    } finally {
      prefixCaptureRef.current = saved
    }
  })

describe("BTW side question engine", () => {
  it.instance(
    "a session with no activity answers with a clear message and spawns nothing",
    () =>
      Effect.gen(function* () {
        yield* useConfig()
        const sessions = yield* Session.Service
        const provider = yield* Provider.Service
        const target = yield* sessions.create({ title: "BTW empty", permission: allowAll })
        const inputs: SpawnInput[] = []
        const result = yield* withPrefixCapture(
          forkQuery(sessions, provider, supervisor(inputs), target.id, "why?"),
        )
        expect(result).toContain("has no activity yet")
        expect(inputs).toEqual([])
        expect(yield* sessions.children(target.id)).toEqual([])
      }),
    60_000,
  )

  it.instance(
    "the main session history and counters are unchanged; exactly one ask: child is created",
    () =>
      Effect.gen(function* () {
        yield* useConfig()
        const sessions = yield* Session.Service
        const provider = yield* Provider.Service
        const target = yield* sessions.create({ title: "BTW guard", permission: allowAll })
        yield* seed(target.id, "BTW-MAIN-MARKER")
        const before = yield* sessions.messages({ sessionID: target.id, agentID: "*" })
        const beforeCounts = yield* sessions.counts(target.id)
        const beforeChildren = yield* sessions.children(target.id)
        const inputs: SpawnInput[] = []

        const result = yield* withPrefixCapture(
          forkQuery(sessions, provider, supervisor(inputs, "GUARD-ANSWER"), target.id, "guard?"),
        )
        expect(result).toBe("GUARD-ANSWER")

        const after = yield* sessions.messages({ sessionID: target.id, agentID: "*" })
        expect(after.map((message) => message.info.id)).toEqual(before.map((message) => message.info.id))
        expect(after.map((message) => message.info.role)).toEqual(before.map((message) => message.info.role))
        expect(yield* sessions.counts(target.id)).toEqual(beforeCounts)

        const children = yield* sessions.children(target.id)
        expect(children).toHaveLength(beforeChildren.length + 1)
        expect(children.filter((child) => child.title.startsWith("ask: "))).toHaveLength(1)
        expect(inputs).toHaveLength(1)
        expect(inputs[0].tools).toEqual(["read", "grep", "glob"])
      }),
    60_000,
  )

  it.instance(
    "the side question uses the main session's model; an explicit selection does not override it",
    () =>
      Effect.gen(function* () {
        yield* useConfig()
        const sessions = yield* Session.Service
        const provider = yield* Provider.Service
        const target = yield* sessions.create({ title: "BTW model", permission: allowAll })
        yield* seed(target.id, "BTW-MODEL-MARKER", { modelID: "other-model" })
        const inputs: SpawnInput[] = []
        yield* withPrefixCapture(
          forkQuery(
            sessions,
            provider,
            supervisor(inputs),
            target.id,
            "model?",
            undefined,
            { providerID: "test", modelID: "test-model" },
          ),
        )
        expect(inputs).toHaveLength(1)
        expect(String(inputs[0].model?.providerID)).toBe("test")
        expect(String(inputs[0].model?.modelID)).toBe("other-model")
      }),
    60_000,
  )

  it.instance(
    "concurrent rapid asks all complete, create one child each, and surface no database lock",
    () =>
      Effect.gen(function* () {
        yield* useConfig()
        const sessions = yield* Session.Service
        const provider = yield* Provider.Service
        const target = yield* sessions.create({ title: "BTW concurrent", permission: allowAll })
        yield* seed(target.id, "BTW-CONCURRENT-MARKER")
        const inputs: SpawnInput[] = []
        const answers = yield* withPrefixCapture(
          Effect.forEach(
            Array.from({ length: 8 }, (_, index) => index),
            (index) => forkQuery(sessions, provider, supervisor(inputs, `A-${index}`), target.id, `q-${index}?`),
            { concurrency: "unbounded" },
          ),
        )
        expect(answers.toSorted()).toEqual(Array.from({ length: 8 }, (_, index) => `A-${index}`).toSorted())
        expect(answers.some((answer) => /database is locked/i.test(answer))).toBe(false)
        expect(inputs).toHaveLength(8)
        const children = yield* sessions.children(target.id)
        expect(children.filter((child) => child.title.startsWith("ask: "))).toHaveLength(8)
      }),
    60_000,
  )
})
