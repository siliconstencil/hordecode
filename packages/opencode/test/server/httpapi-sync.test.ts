import { afterEach, describe, expect, mock } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Context, Effect, Layer } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { SyncPaths } from "../../src/server/routes/instance/httpapi/groups/sync"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { EventSequenceTable, EventTable } from "@opencode-ai/core/event/sql"
import { EventV2 } from "@opencode-ai/core/event"
import { Database } from "@opencode-ai/core/database/database"
import { symlinkSync } from "node:fs"
import path from "node:path"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES
const context = Context.empty() as Context.Context<unknown>
const it = testEffect(
  Layer.mergeAll(LayerNode.compile(LayerNode.group([Session.node, Database.node])), httpApiLayer),
)

afterEach(async () => {
  mock.restore()
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

describe("sync HttpApi", () => {
  it.instance(
    "serves start and history; refuses replay without a credential",
    () =>
      Effect.gen(function* () {
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        const tmp = yield* TestInstance
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }
        const session = yield* Session.use.create({ title: "sync" })

        const started = yield* requestInDirectory(SyncPaths.start, tmp.directory, { method: "POST", headers })
        expect(started.status).toBe(200)
        expect(yield* started.json).toBe(true)

        const history = yield* requestInDirectory(SyncPaths.history, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
        expect(history.status).toBe(200)
        const rows = (yield* history.json) as Array<{
          id: string
          aggregate_id: string
          seq: number
          type: string
          data: Record<string, unknown>
        }>
        expect(rows.map((row) => row.aggregate_id)).toContain(session.id)

        const replayed = yield* requestInDirectory(SyncPaths.replay, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            directory: tmp.directory,
            events: rows
              .filter((row) => row.aggregate_id === session.id)
              .map((row) => ({
                id: row.id,
                aggregateID: row.aggregate_id,
                seq: row.seq,
                type: row.type,
                data: row.data,
              })),
          }),
        })
        // AT-9: replay mutates session ownership across directories, so it
        // refuses by default when the server has no password to validate.
        expect(replayed.status).toBe(401)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses steal without a credential",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const session = yield* Session.use.create({ title: "to-steal-bad" })
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }

        const response = yield* requestInDirectory(SyncPaths.steal, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionID: session.id }),
        })

        // Strict auth runs before the handler: a no-password server cannot
        // prove the caller may move a session, so the route answers 401.
        expect(response.status).toBe(401)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "validates seq values",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }
        const cases = [
          {
            path: SyncPaths.history,
            body: { aggregate: -1 },
            status: 400,
          },
          {
            path: SyncPaths.history,
            body: { aggregate: 1.5 },
            status: 400,
          },
          // Replay validates its payload only after strict auth, which has no
          // credential to check on a no-password server.
          {
            path: SyncPaths.replay,
            body: {
              directory: tmp.directory,
              events: [{ id: "event", aggregateID: "session", seq: -1, type: "session.created", data: {} }],
            },
            status: 401,
          },
          {
            path: SyncPaths.replay,
            body: {
              directory: tmp.directory,
              events: [{ id: "event", aggregateID: "session", seq: 1.5, type: "session.created", data: {} }],
            },
            status: 401,
          },
          {
            path: SyncPaths.replay,
            body: {
              directory: tmp.directory,
              events: [{ id: "event", aggregateID: "session", seq: 0, type: "session.created", data: {} }],
            },
            status: 401,
          },
        ]

        for (const item of cases) {
          const response = yield* requestInDirectory(item.path, tmp.directory, {
            method: "POST",
            headers,
            body: JSON.stringify(item.body),
          })
          expect(response.status).toBe(item.status)
        }
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "scopes history to sessions in the instance directory",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }
        const local = yield* Session.use.create({ title: "local" })

        // SCP: a foreign session + event seeded directly, as if another
        // directory had synced it into the same store.
        const foreign = SessionID.make("ses_scp_foreign")
        const { db } = yield* Database.Service
        const now = Date.now()
        yield* db
          .insert(SessionTable)
          .values({
            id: foreign,
            project_id: local.projectID as never,
            parent_id: null,
            slug: "scp-foreign",
            directory: path.join(tmp.directory, "elsewhere"),
            title: "foreign",
            version: "test",
            time_created: now,
            time_updated: now,
          })
          .run()
        yield* db.insert(EventSequenceTable).values({ aggregate_id: foreign, seq: 1 }).run()
        yield* db
          .insert(EventTable)
          .values({
            id: EventV2.ID.make("evt_scp_foreign"),
            aggregate_id: foreign,
            seq: 1,
            type: "session.created",
            data: { sessionID: foreign },
          })
          .run()

        // A child of the admitted root runs in its own directory and must
        // still be returned by the recursive scope.
        const child = SessionID.make("ses_scp_child")
        yield* db
          .insert(SessionTable)
          .values({
            id: child,
            project_id: local.projectID as never,
            parent_id: local.id as never,
            slug: "scp-child",
            directory: path.join(tmp.directory, "child"),
            title: "child",
            version: "test",
            time_created: now,
            time_updated: now,
          })
          .run()
        yield* db.insert(EventSequenceTable).values({ aggregate_id: child, seq: 1 }).run()
        yield* db
          .insert(EventTable)
          .values({
            id: EventV2.ID.make("evt_scp_child"),
            aggregate_id: child,
            seq: 1,
            type: "session.created",
            data: { sessionID: child },
          })
          .run()

        const read = (body: unknown) =>
          Effect.gen(function* () {
            const response = yield* requestInDirectory(SyncPaths.history, tmp.directory, {
              method: "POST",
              headers,
              body: JSON.stringify(body),
            })
            expect(response.status).toBe(200)
            return (yield* response.json) as Array<{ aggregate_id: string; seq: number }>
          })

        const all = yield* read({})
        expect(all.some((row) => row.aggregate_id === foreign)).toBe(false)
        expect(all.some((row) => row.aggregate_id === local.id)).toBe(true)
        expect(all.some((row) => row.aggregate_id === child)).toBe(true)

        // The client's state map still narrows its own aggregates by seq.
        const narrowed = yield* read({ [local.id]: 0 })
        expect(narrowed.some((row) => row.aggregate_id === foreign)).toBe(false)
        expect(narrowed.filter((row) => row.aggregate_id === local.id).every((row) => row.seq > 0)).toBe(true)
        expect(narrowed.some((row) => row.aggregate_id === child)).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "admits symlinked and trailing-separator spellings of the instance directory",
    () =>
      Effect.gen(function* () {
        if (process.platform === "win32") return
        const tmp = yield* TestInstance
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }
        const anchor = yield* Session.use.create({ title: "anchor" })
        const { db } = yield* Database.Service
        const now = Date.now()

        const alias = path.join(tmp.directory, "alias-directory")
        symlinkSync(tmp.directory, alias)
        const trailing = tmp.directory + path.sep
        const other = path.join(tmp.directory, "other-directory")

        const seeded = [
          { id: SessionID.make("ses_symlink"), directory: alias },
          { id: SessionID.make("ses_trailing"), directory: trailing },
          { id: SessionID.make("ses_other"), directory: other },
        ]
        for (const session of seeded) {
          yield* db
            .insert(SessionTable)
            .values({
              id: session.id,
              project_id: anchor.projectID as never,
              parent_id: null,
              slug: `spelling-${session.id}`,
              directory: session.directory,
              title: String(session.id),
              version: "test",
              time_created: now,
              time_updated: now,
            })
            .run()
          yield* db.insert(EventSequenceTable).values({ aggregate_id: session.id, seq: 1 }).run()
          yield* db
            .insert(EventTable)
            .values({
              id: EventV2.ID.make(`evt_${session.id}`),
              aggregate_id: session.id,
              seq: 1,
              type: "session.created",
              data: { sessionID: session.id },
            })
            .run()
        }

        const response = yield* requestInDirectory(SyncPaths.history, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
        expect(response.status).toBe(200)
        const rows = (yield* response.json) as Array<{ aggregate_id: string }>
        const ids = new Set(rows.map((row) => row.aggregate_id))
        expect(ids.has("ses_symlink")).toBe(true)
        expect(ids.has("ses_trailing")).toBe(true)
        expect(ids.has("ses_other")).toBe(false)
        expect(ids.has(anchor.id)).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance.skip(
    "returns structured validation errors",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const response = yield* Effect.promise(() =>
          HttpApiApp.webHandler().handler(
            new Request(`http://localhost${SyncPaths.history}`, {
              method: "POST",
              headers: { "x-opencode-directory": tmp.directory, "content-type": "application/json" },
              body: JSON.stringify({ aggregate: -1 }),
            }),
            context,
          ),
        )

        expect(response.status).toBe(400)
        expect(response.headers.get("content-type") ?? "").toContain("application/json")
        const body = (yield* Effect.promise(() => response.json())) as Record<string, unknown>
        expect(body.success).toBe(false)
        expect(Array.isArray(body.error) || Array.isArray(body.errors)).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )
})
