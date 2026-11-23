// regression test: the CLI prefix resolver needs an id lookup, not a row page.
// `listByIDPrefix` must match exact ids and prefixes in SQL, treat LIKE
// wildcards in the needle as literal text, and keep the archived filter.
import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect } from "effect"
import { Project } from "@/project/project"
import { Session as SessionNs } from "@/session/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([SessionNs.node, SessionProjector.node, Project.node, CrossSpawnSpawner.node])),
)

const withSession = (input?: Parameters<SessionNs.Interface["create"]>[0]) =>
  Effect.acquireRelease(SessionNs.use.create(input), (created) =>
    SessionNs.Service.use((session) => session.remove(created.id).pipe(Effect.ignore)),
  )

describe("session.listByIDPrefix", () => {
  it.instance(
    "returns the exact id and its prefix",
    () =>
      Effect.gen(function* () {
        yield* TestInstance
        const target = yield* withSession({ title: "target" })
        const other = yield* withSession({ title: "other" })

        const exact = yield* SessionNs.Service.use((session) => session.listByIDPrefix({ prefix: String(target.id) }))
        expect(exact.map((s) => s.id)).toEqual([target.id])

        const prefixed = yield* SessionNs.Service.use((session) =>
          session.listByIDPrefix({ prefix: String(target.id).slice(0, -4) }),
        )
        const ids = prefixed.map((s) => s.id)
        expect(ids).toContain(target.id)
        expect(ids).not.toContain(other.id)
      }),
    { git: true },
  )

  it.instance(
    "treats LIKE wildcards in the needle as literal text",
    () =>
      Effect.gen(function* () {
        yield* TestInstance
        yield* withSession({ title: "present" })

        const percent = yield* SessionNs.Service.use((session) => session.listByIDPrefix({ prefix: "%" }))
        expect(percent).toEqual([])

        const underscore = yield* SessionNs.Service.use((session) => session.listByIDPrefix({ prefix: "____" }))
        expect(underscore).toEqual([])
      }),
    { git: true },
  )

  it.instance(
    "excludes an archived session",
    () =>
      Effect.gen(function* () {
        yield* TestInstance
        const archived = yield* withSession({ title: "archived" })
        yield* SessionNs.Service.use((session) =>
          session.setArchived({ sessionID: archived.id, time: Date.now() }),
        )

        const found = yield* SessionNs.Service.use((session) =>
          session.listByIDPrefix({ prefix: String(archived.id) }),
        )
        expect(found).toEqual([])
      }),
    { git: true },
  )
})
