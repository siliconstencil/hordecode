// The live opencode Permission service scopes a reply to the session tree it was
// given in. An "always" recorded at a tree root resolves the same pending ask in
// its child session, while an unrelated root stays pending. This drives the real
// service against a real (file-backed test) database, where the session tree is
// read from SessionTable.parent_id exactly as the product does.
import { describe, expect } from "bun:test"
import { Effect, Exit, Fiber, Layer, Option } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { SessionID } from "@opencode-ai/core/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { Database as StorageDb } from "@opencode-ai/core/storage"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Permission } from "@/permission"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const env = AppNodeBuilder.build(
  LayerNode.group([Permission.node, EventV2Bridge.node, InstanceStore.node, Database.node]),
  [[InstanceStore.bootstrapNode, noopBootstrap]],
)
const it = testEffect(env)

const PROJECT = "proj-permission-tree-reply"
const ROOT = SessionID.make("ses_perm_tree_root")
const CHILD = SessionID.make("ses_perm_tree_child")
const OTHER = SessionID.make("ses_perm_tree_other")

const ROOT_REQUEST = PermissionV1.ID.make("permission_tree_root")
const CHILD_REQUEST = PermissionV1.ID.make("permission_tree_child")
const OTHER_REQUEST = PermissionV1.ID.make("permission_tree_other")

const seed = (directory: string) =>
  Effect.sync(() =>
    StorageDb.use((db: any) => {
      db.insert(ProjectTable).values({ id: PROJECT, worktree: directory, sandboxes: [] }).onConflictDoNothing().run()
      for (const [id, parent] of [
        [ROOT, null],
        [CHILD, ROOT],
        [OTHER, null],
      ] as const) {
        db.insert(SessionTable)
          .values({
            id,
            project_id: PROJECT,
            parent_id: parent,
            slug: id,
            directory,
            title: id,
            version: "0.2.0",
          })
          .onConflictDoNothing()
          .run()
      }
    }),
  )

const ask = (sessionID: SessionID, id: PermissionV1.ID) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask({
      id,
      sessionID,
      permission: "bash",
      patterns: ["ls"],
      metadata: {},
      always: ["ls"],
      ruleset: [],
    })
  })

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    for (let i = 0; i < 100; i++) {
      if ((yield* permission.list()).length === count) return
      yield* Effect.sleep("10 millis")
    }
    throw new Error(`timed out waiting for ${count} pending permission request(s)`)
  })

describe("permission reply is tree-scoped in the live service", () => {
  it.instance(
    "an always reply at the root resolves its child but not an unrelated root",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        yield* seed(test.directory)
        const permission = yield* Permission.Service

        const rootFiber = yield* ask(ROOT, ROOT_REQUEST).pipe(Effect.forkScoped)
        const childFiber = yield* ask(CHILD, CHILD_REQUEST).pipe(Effect.forkScoped)
        const otherFiber = yield* ask(OTHER, OTHER_REQUEST).pipe(Effect.forkScoped)
        yield* waitForPending(3)

        yield* permission.reply({ requestID: ROOT_REQUEST, reply: "always" })

        yield* Fiber.join(rootFiber)
        const childExit = yield* Fiber.await(childFiber).pipe(Effect.timeoutOption("1 second"))
        expect(Option.isSome(childExit)).toBe(true)
        if (Option.isSome(childExit)) expect(Exit.isSuccess(childExit.value)).toBe(true)

        const otherExit = yield* Fiber.await(otherFiber).pipe(Effect.timeoutOption("200 millis"))
        expect(Option.isNone(otherExit)).toBe(true)
        yield* Fiber.interrupt(otherFiber)
      }),
    { git: true },
  )
})
