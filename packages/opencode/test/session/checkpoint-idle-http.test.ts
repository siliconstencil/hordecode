import { afterEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/unstable/http"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { Database as DatabaseStorage, eq } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { Flag } from "@opencode-ai/core/flag/flag"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { Session } from "../../src/session/session"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { appendAssistantToolMessage } from "../lib/checkpoint-harness"
import { TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"
import { httpApiLayer } from "../server/httpapi-layer"

const noopBootstrapLayer = Layer.succeed(
  InstanceBootstrap.Service,
  InstanceBootstrap.Service.of({ run: Effect.void }),
)

const appLayer = AppNodeBuilder.build(
  LayerNode.group([FSUtil.node, CrossSpawnSpawner.node, InstanceStore.node, Database.node, Session.node]),
  [[InstanceStore.bootstrapNode, noopBootstrapLayer]],
)

const it = testEffect(Layer.mergeAll(appLayer, httpApiLayer))

const sdkFor = (directory: string) =>
  HttpServer.HttpServer.use((server) =>
    Effect.sync(() => {
      const baseUrl = HttpServer.formatAddress(server.address)
      const fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const source = request instanceof Request ? request : new Request(request, init)
          const url = new URL(source.url)
          return globalThis.fetch(new Request(new URL(`${url.pathname}${url.search}`, baseUrl), source))
        },
        { preconnect: globalThis.fetch.preconnect },
      ) satisfies typeof globalThis.fetch
      return createOpencodeClient({ baseUrl: "http://localhost", directory, fetch })
    }),
  )

afterEach(async () => {
  Flag.OPENCODE_SERVER_PASSWORD = undefined
  Flag.OPENCODE_SERVER_USERNAME = undefined
  await disposeAllInstances()
  await resetDatabase()
})

describe("idle checkpoint live HTTP path", () => {
  it.live(
    "spawns the idle writer after a real prompt turn publishes idle",
    () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const directory = yield* tmpdirScoped({
          git: false,
          config: { ...testProviderConfig(llm.url), formatter: false, lsp: false },
        })
        const sdk = yield* sdkFor(directory)

        const created = yield* Effect.promise(() =>
          sdk.session.create({
            title: "idle checkpoint http",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          }),
        )
        expect(created.response.status).toBe(200)
        const sessionID = created.data!.id

        for (const text of ["one", "two", "three"]) {
          // The idle trigger needs >= 2 tool calls in the delta since the
          // watermark: record a finished tool turn before the last prompt.
          if (text === "three") appendAssistantToolMessage(sessionID as SessionID)
          yield* llm.text(`reply ${text}`)
          const result = yield* Effect.promise(() =>
            sdk.session.prompt({
              sessionID,
              agent: "build",
              model: { providerID: "test", modelID: "test-model" },
              parts: [{ type: "text", text }],
            }),
          )
          expect(result.response.status).toBe(200)
        }

        const writer = yield* pollWithTimeout(
          Effect.sync(() => {
            const rows = DatabaseStorage.use((db) =>
              db.select().from(SessionTable).where(eq(SessionTable.parent_id, sessionID as SessionID)).all(),
            )
            return rows.find((row) => row.metadata?.checkpointTrigger === "idle")
          }),
          "idle checkpoint writer child never appeared",
          "15 seconds",
        )

        expect(writer.title).toStartWith("checkpoint-writer:")
      }).pipe(Effect.provide(TestLLMServer.layer)),
  )
})
