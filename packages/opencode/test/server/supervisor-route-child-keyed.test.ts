// Live server-route proof: the parent session supervisor endpoint must include
// child-keyed subagent rows linked through Session.parent_id.
import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import { Session as SessionNs } from "@/session/session"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { SupervisorRegistryNode } from "@/effect/supervisor-node"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffect(
  Layer.mergeAll(LayerNode.compile(SessionNs.node), LayerNode.compile(SupervisorRegistryNode), httpApiLayer),
)

afterEach(async () => {
  await disposeAllInstances()
})

describe("session supervisor route", () => {
  it.instance(
    "lists a child supervisor on the parent session route",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sessions = yield* SessionNs.Service
        const registry = yield* SupervisorRegistryService.Service
        const parent = yield* sessions.create({ title: "supcancel route parent" })
        const child = yield* sessions.create({ parentID: parent.id, title: "supcancel route child" })
        yield* registry.register({
          sessionID: child.id as SessionID,
          supervisorID: "general-1",
          mode: "subagent",
          parentSupervisorID: "main",
          agent: "general",
          description: "supcancel route child",
          contextMode: "none",
          background: true,
          lifecycle: "ephemeral",
        })

        const response = yield* requestInDirectory(`/session/${parent.id}/supervisor`, test.directory)
        expect(response.status).toBe(200)
        const rows = (yield* response.json) as Array<{ supervisor_id: string; session_id: string }>
        expect(rows.some((row) => row.supervisor_id === "general-1" && row.session_id === child.id)).toBe(true)
      }),
    60_000,
  )
})
