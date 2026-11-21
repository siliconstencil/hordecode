import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Layer } from "effect"
import { Effect } from "effect"
import { Session as SessionNs } from "@/session/session"
import { MessageID } from "../../src/session/schema"
import type { SessionID } from "../../src/session/schema"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffect(Layer.mergeAll(LayerNode.compile(SessionNs.node), httpApiLayer))

const model = {
  providerID: ProviderV2.ID.make("test"),
  modelID: ModelV2.ID.make("test"),
}

afterEach(async () => {
  await disposeAllInstances()
})

const counts = (sessionID: SessionID, directory: string) =>
  requestInDirectory(`/session/${sessionID}/counts`, directory).pipe(
    Effect.flatMap((response) =>
      response.json.pipe(
        Effect.map((body) => ({ status: response.status, body: body as { turns: number; steps: number; createdAt: number | null } })),
      ),
    ),
  )

const fill = Effect.fn("SessionCountsTest.fill")(function* (sessionID: SessionID, turns: number, directory: string) {
  const session = yield* SessionNs.Service
  const start = 1_700_000_000_000
  yield* Effect.forEach(
    Array.from({ length: turns }, (_, i) => i),
    (i) =>
      Effect.gen(function* () {
        yield* session.updateMessage({
          id: MessageID.ascending(),
          sessionID,
          role: "user",
          time: { created: start + i * 2 },
          agent: "test",
          model,
          tools: {},
        })
        yield* session.updateMessage({
          id: MessageID.ascending(),
          sessionID,
          role: "assistant",
          mode: "build",
          agent: "test",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { output: 1, input: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.modelID,
          providerID: model.providerID,
          parentID: MessageID.ascending(),
          time: { created: start + i * 2 + 1, completed: start + i * 2 + 1 },
          finish: "end_turn",
        })
      }),
  )
})

describe("session counts endpoint", () => {
  it.instance(
    "counts the whole session, not the 100-message window",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* SessionNs.use.create({})
        yield* fill(session.id, 150, test.directory)

        const result = yield* counts(session.id, test.directory)
        expect(result.status).toBe(200)
        expect(result.body).toEqual({ turns: 150, steps: 150, createdAt: 1_700_000_000_000 })
      }),
    { git: true },
  )

  it.instance(
    "refuses a session owned by a foreign directory",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const other = `${test.directory}/other`
        const session = yield* SessionNs.use.create({ directory: other })

        const result = yield* counts(session.id, test.directory)
        expect(result.status).toBe(404)
      }),
    { git: true },
  )
})
