import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { SessionID } from "@opencode-ai/core/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { Database as StorageDb } from "@opencode-ai/core/storage"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { ClientPresence } from "../../src/client-presence"
import { Permission } from "../../src/permission"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const instanceEnv = AppNodeBuilder.build(
  LayerNode.group([Permission.node, ClientPresence.node, EventV2Bridge.node, InstanceStore.node, Database.node]),
  [[InstanceStore.bootstrapNode, noopBootstrap]],
)
const it = testEffect(instanceEnv)

const PROJECT = "proj-permission-bgask"
const PARENT = SessionID.make("ses_bgask_parent")
const CHILD = SessionID.make("ses_bgask_child")
const CHILD_TITLE = "Inspect the failing test (@explore subagent)"

const seed = (directory: string) =>
  Effect.sync(() =>
    StorageDb.use((db: any) => {
      db.insert(ProjectTable).values({ id: PROJECT, worktree: directory, sandboxes: [] }).onConflictDoNothing().run()
      for (const [id, parent, title] of [
        [PARENT, null, "Parent session"],
        [CHILD, PARENT, CHILD_TITLE],
      ] as const) {
        db.insert(SessionTable)
          .values({
            id,
            project_id: PROJECT,
            parent_id: parent,
            slug: id,
            directory,
            title,
            version: "0.2.0",
          })
          .onConflictDoNothing()
          .run()
      }
    }),
  )

const withTui = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const previous = process.env["HORDECODE_TUI"]
    process.env["HORDECODE_TUI"] = "1"
    return effect.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (previous === undefined) delete process.env["HORDECODE_TUI"]
          else process.env["HORDECODE_TUI"] = previous
        }),
      ),
    )
  })

const withoutTui = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const previous = process.env["HORDECODE_TUI"]
    delete process.env["HORDECODE_TUI"]
    return effect.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (previous !== undefined) process.env["HORDECODE_TUI"] = previous
        }),
      ),
    )
  })

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    for (let i = 0; i < 100; i++) {
      const pending = yield* permission.list()
      if (pending.length === count) return pending
      yield* Effect.sleep("10 millis")
    }
    throw new Error(`timed out waiting for ${count} pending permission request(s)`)
  })

const forcedAsk = (sessionID: SessionID, id: PermissionV1.ID, extra?: Partial<PermissionV1.AskInput>): PermissionV1.AskInput => ({
  id,
  sessionID,
  permission: "bash_delete",
  patterns: ["rm some-file"],
  metadata: { command: "rm some-file" },
  always: [],
  ruleset: [],
  interactive: false,
  ...extra,
})

describe("background permission ask with an interactive client", () => {
  it.instance(
    "a client attached sees the forced ask with the subagent name and can allow it",
    () =>
      withoutTui(
        Effect.gen(function* () {
          const test = yield* TestInstance
          yield* seed(test.directory)
          const presence = yield* ClientPresence.Service
          const release = yield* presence.attach()
          yield* Effect.addFinalizer(() => release)
          const permission = yield* Permission.Service
          const events = yield* EventV2Bridge.Service
          const asked: PermissionV1.Request[] = []
          const unsub = yield* events.listen((event) => {
            if (event.type === Permission.Event.Asked.type) asked.push(event.data as PermissionV1.Request)
            return Effect.void
          })
          yield* Effect.addFinalizer(() => unsub)

          const id = PermissionV1.ID.make("perm_bgask_allowed")
          const fiber = yield* permission.ask(forcedAsk(CHILD, id)).pipe(Effect.forkScoped)
          const pending = yield* waitForPending(1)

          expect(pending[0]?.id).toBe(id)
          expect(pending[0]?.metadata.subagent).toBe(CHILD_TITLE)
          expect(asked).toHaveLength(1)
          expect(asked[0]?.sessionID).toBe(CHILD)
          expect(asked[0]?.metadata.subagent).toBe(CHILD_TITLE)

          yield* permission.reply({ requestID: id, reply: "once" })
          expect(Exit.isSuccess(yield* Fiber.await(fiber))).toBe(true)
          expect(yield* permission.list()).toHaveLength(0)
        }),
      ),
    { git: true },
  )

  it.instance(
    "a client attached sees an explicit ask and can allow it",
    () =>
      withTui(
        Effect.gen(function* () {
          const test = yield* TestInstance
          yield* seed(test.directory)
          const permission = yield* Permission.Service

          const id = PermissionV1.ID.make("perm_bgask_explicit")
          const fiber = yield* permission
            .ask(
              forcedAsk(CHILD, id, {
                permission: "webfetch_local",
                patterns: ["127.0.0.1:3000"],
                metadata: { url: "http://127.0.0.1:3000" },
                always: ["127.0.0.1:3000"],
              }),
            )
            .pipe(Effect.forkScoped)
          const pending = yield* waitForPending(1)

          expect(pending[0]?.permission).toBe("webfetch_local")
          expect(pending[0]?.metadata.subagent).toBe(CHILD_TITLE)
          yield* permission.reply({ requestID: id, reply: "once" })
          expect(Exit.isSuccess(yield* Fiber.await(fiber))).toBe(true)
        }),
      ),
    { git: true },
  )

  it.instance(
    "no client attached refuses the forced ask at once without a question",
    () =>
      withoutTui(
        Effect.gen(function* () {
          const test = yield* TestInstance
          yield* seed(test.directory)
          const permission = yield* Permission.Service
          const events = yield* EventV2Bridge.Service
          let asked = 0
          const unsub = yield* events.listen((event) => {
            if (event.type === Permission.Event.Asked.type) asked += 1
            return Effect.void
          })
          yield* Effect.addFinalizer(() => unsub)

          const exit = yield* permission
            .ask(forcedAsk(CHILD, PermissionV1.ID.make("perm_bgask_none")))
            .pipe(Effect.exit)
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            expect(Cause.squash(exit.cause)).toBeInstanceOf(Permission.NonInteractiveDeniedError)
          }
          expect(asked).toBe(0)
          expect(yield* permission.list()).toHaveLength(0)
        }),
      ),
    { git: true },
  )

  it.effect(
    "a client attached question times out after the default timeout when left unanswered",
    () =>
      withTui(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          const id = PermissionV1.ID.make("perm_bgask_timeout")
          const fiber = yield* permission
            .ask(forcedAsk(CHILD, id))
            .pipe(Effect.forkScoped)

          yield* TestClock.adjust("5 minutes")
          const exit = yield* Fiber.await(fiber)
          expect(Exit.isFailure(exit)).toBe(true)
          const error = Exit.isFailure(exit)
            ? (Cause.squash(exit.cause) as { _tag?: string; message?: string })
            : undefined
          expect(error?._tag).toBe("PermissionTimeoutError")
          expect(error?.message).toContain("Permission request timed out after 300s")
          expect(error?.message).toContain("The user did not answer")
          expect(yield* permission.list()).toHaveLength(0)
        }),
      ),
  )

  it.instance(
    "aborting the child closes the published question",
    () =>
      withTui(
        Effect.gen(function* () {
          const test = yield* TestInstance
          yield* seed(test.directory)
          const permission = yield* Permission.Service
          const events = yield* EventV2Bridge.Service
          const replies: Array<{ sessionID: string; requestID: string; reply: string }> = []
          const unsub = yield* events.listen((event) => {
            if (event.type === Permission.Event.Replied.type)
              replies.push(event.data as { sessionID: string; requestID: string; reply: string })
            return Effect.void
          })
          yield* Effect.addFinalizer(() => unsub)

          const id = PermissionV1.ID.make("perm_bgask_abort")
          const controller = new AbortController()
          const fiber = yield* permission.ask(forcedAsk(CHILD, id), controller.signal).pipe(Effect.forkScoped)
          yield* waitForPending(1)
          controller.abort()

          const exit = yield* Fiber.await(fiber)
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(PermissionV1.RejectedError)
          expect(replies).toContainEqual({ sessionID: CHILD, requestID: id, reply: "reject" })
          expect(yield* permission.list()).toHaveLength(0)
        }),
      ),
    { git: true },
  )
})
