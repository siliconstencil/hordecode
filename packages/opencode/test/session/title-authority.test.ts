import { describe, expect } from "bun:test"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Layer } from "effect"
import { Session as SessionNs } from "@/session/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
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

const create = (session: SessionNs.Interface) =>
  Effect.acquireRelease(session.create({}), (info) => session.remove(info.id).pipe(Effect.ignore))

describe("session title authority", () => {
  it.instance("create defaults to an unprotected fallback title at revision zero", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)

      expect(info.titleSource).toBe("fallback")
      expect(info.titleRevision).toBe(0)
      expect(SessionNs.isDefaultTitle(info.title)).toBe(true)

      const reloaded = yield* session.get(info.id)
      expect(reloaded.titleSource).toBe("fallback")
      expect(reloaded.titleRevision).toBe(0)
    }),
  )

  it.instance("a user set claims the title and bumps the revision", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)

      const snapshot = yield* session.setTitle({
        sessionID: info.id,
        title: "User title",
        expectedRevision: 0,
      })
      expect(snapshot).toEqual({
        sessionID: info.id,
        title: "User title",
        titleSource: "user",
        titleRevision: 1,
      })

      const reloaded = yield* session.get(info.id)
      expect(reloaded.title).toBe("User title")
      expect(reloaded.titleSource).toBe("user")
      expect(reloaded.titleRevision).toBe(1)
    }),
  )

  it.instance("a stale revision against a user title conflicts with the current snapshot", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)
      yield* session.setTitle({ sessionID: info.id, title: "First", expectedRevision: 0 })

      const error = yield* session
        .setTitle({ sessionID: info.id, title: "Second", expectedRevision: 0 })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(SessionNs.TitleConflictError)
      expect((error as SessionNs.TitleConflictError).current).toEqual({
        sessionID: info.id,
        title: "First",
        titleSource: "user",
        titleRevision: 1,
      })

      const reloaded = yield* session.get(info.id)
      expect(reloaded.title).toBe("First")
      expect(reloaded.titleRevision).toBe(1)
    }),
  )

  it.instance("a future revision is rejected as a revision error", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)

      const error = yield* session
        .setTitle({ sessionID: info.id, title: "Ahead", expectedRevision: 5 })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(SessionNs.TitleRevisionError)

      const reloaded = yield* session.get(info.id)
      expect(reloaded.titleSource).toBe("fallback")
      expect(reloaded.titleRevision).toBe(0)
    }),
  )

  it.instance("generated and fallback writers cannot overwrite a user title", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)
      yield* session.setTitle({ sessionID: info.id, title: "User title", expectedRevision: 0 })

      const generated = yield* session.setTitleIfDefault({
        sessionID: info.id,
        title: "Generated title",
        expectedRevision: 1,
        source: "generated",
      })
      expect(generated).toBe(false)

      const fallback = yield* session.setTitleIfDefault({
        sessionID: info.id,
        title: "Fallback title",
        expectedRevision: 1,
        source: "fallback",
      })
      expect(fallback).toBe(false)

      const reloaded = yield* session.get(info.id)
      expect(reloaded.title).toBe("User title")
      expect(reloaded.titleSource).toBe("user")
      expect(reloaded.titleRevision).toBe(1)
    }),
  )

  it.instance("fallback -> generated succeeds at the expected revision and survives reload", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const info = yield* create(session)

      const changed = yield* session.setTitleIfDefault({
        sessionID: info.id,
        title: "Generated title",
        expectedRevision: 0,
        source: "generated",
      })
      expect(changed).toBe(true)

      const reloaded = yield* session.get(info.id)
      expect(reloaded.title).toBe("Generated title")
      expect(reloaded.titleSource).toBe("generated")
      expect(reloaded.titleRevision).toBe(1)
    }),
  )
})
