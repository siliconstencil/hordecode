import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Layer } from "effect"
import { Effect } from "effect"
import { Session as SessionNs } from "@/session/session"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { MessageID } from "../../src/session/schema"
import type { SessionID } from "../../src/session/schema"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffect(
  Layer.mergeAll(LayerNode.compile(LayerNode.group([SessionNs.node, Database.node])), httpApiLayer),
)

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

// Seed persisted message rows in one transaction instead of 300
// durable updateMessage events in setup; matches test/server/session-messages.test.ts
// fill (opencode 1.19.6 test/server/session-messages.test.ts:48-79). The
// counts endpoint contract is unchanged.
const fill = Effect.fn("SessionCountsTest.fill")(function* (sessionID: SessionID, turns: number, directory: string) {
  const { db } = yield* Database.Service
  const start = 1_700_000_000_000
  const rows = Array.from({ length: turns }, (_, i) => {
    const userID = MessageID.ascending()
    const assistantID = MessageID.ascending()
    return [
      {
        id: userID,
        session_id: sessionID,
        agent_id: "main",
        time_created: start + i * 2,
        time_updated: start + i * 2,
        data: {
          id: userID,
          sessionID,
          role: "user",
          time: { created: start + i * 2 },
          agent: "test",
          model,
          tools: {},
        } as never,
      },
      {
        id: assistantID,
        session_id: sessionID,
        agent_id: "main",
        time_created: start + i * 2 + 1,
        time_updated: start + i * 2 + 1,
        data: {
          id: assistantID,
          sessionID,
          role: "assistant",
          mode: "build",
          agent: "test",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { output: 1, input: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.modelID,
          providerID: model.providerID,
          parentID: userID,
          time: { created: start + i * 2 + 1, completed: start + i * 2 + 1 },
          finish: "end_turn",
        } as never,
      },
    ]
  }).flat()
  yield* db.transaction(
    (tx) =>
      Effect.gen(function* () {
        for (let offset = 0; offset < rows.length; offset += 100) {
          yield* tx.insert(MessageTable).values(rows.slice(offset, offset + 100)).run()
        }
      }),
    { behavior: "immediate" },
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
