import { afterEach, describe, expect, mock } from "bun:test"
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Config, ConfigProvider, Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/unstable/http"
import { layerWebSocketConstructorGlobal } from "effect/unstable/socket/Socket"
import { eq } from "drizzle-orm"
import { Flag } from "@opencode-ai/core/flag/flag"
import { SyncPaths } from "../../src/server/routes/instance/httpapi/groups/sync"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { ServerAuth } from "../../src/server/auth"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { EventSequenceTable, EventTable } from "@opencode-ai/core/event/sql"
import { EventV2 } from "@opencode-ai/core/event"
import { Database } from "@opencode-ai/core/database/database"
import { archivePath, archiveRows, openArchive } from "@opencode-ai/core/database/archive"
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

// /sync/replay sits behind StrictAuthorization, which denies every request on a
// server with no password. Handler-level validation tests therefore need a
// password-configured server plus a matching credential.
const auth = { username: "hordecode", password: "secret" }
const authorization = ServerAuth.header(auth) ?? ""
const authServedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  HttpApiApp.routes.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ OPENCODE_SERVER_PASSWORD: auth.password }))),
  ),
  { disableListenLog: true, disableLogger: true },
)
const authHttpApiLayer = authServedRoutes.pipe(
  Layer.provide(layerWebSocketConstructorGlobal),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(NodeServices.layer),
)
const itAuth = testEffect(
  Layer.mergeAll(LayerNode.compile(LayerNode.group([Session.node, Database.node])), authHttpApiLayer),
)

// Counts both durable event rows and the aggregate sequence row: a rejected
// replay must write neither.
const storedRows = (aggregateID: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* db.select().from(EventTable).where(eq(EventTable.aggregate_id, aggregateID)).all()
    const sequences = yield* db
      .select()
      .from(EventSequenceTable)
      .where(eq(EventSequenceTable.aggregate_id, aggregateID))
      .all()
    return events.length + sequences.length
  })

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

  itAuth.instance(
    "rejects a sequence gap without writing rows",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = {
          "x-opencode-directory": tmp.directory,
          "content-type": "application/json",
          authorization,
        }
        const aggregate = "ses_replay_gap"

        const response = yield* requestInDirectory(SyncPaths.replay, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            directory: tmp.directory,
            events: [
              { id: EventV2.ID.make("evt_gap_0"), aggregateID: aggregate, seq: 0, type: "session.created", data: {} },
              { id: EventV2.ID.make("evt_gap_2"), aggregateID: aggregate, seq: 2, type: "session.created", data: {} },
            ],
          }),
        })

        expect(response.status).toBe(400)
        expect(yield* storedRows(aggregate)).toBe(0)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  itAuth.instance(
    "rejects a history whose first sequence is not zero without writing rows",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = {
          "x-opencode-directory": tmp.directory,
          "content-type": "application/json",
          authorization,
        }
        const aggregate = "ses_replay_first"

        const response = yield* requestInDirectory(SyncPaths.replay, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            directory: tmp.directory,
            events: [
              { id: EventV2.ID.make("evt_first_1"), aggregateID: aggregate, seq: 1, type: "session.created", data: {} },
            ],
          }),
        })

        expect(response.status).toBe(400)
        expect(yield* storedRows(aggregate)).toBe(0)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  itAuth.instance(
    "rejects a replay spanning more than one aggregate without writing rows",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = {
          "x-opencode-directory": tmp.directory,
          "content-type": "application/json",
          authorization,
        }
        const first = "ses_replay_mixed_a"
        const second = "ses_replay_mixed_b"

        const response = yield* requestInDirectory(SyncPaths.replay, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            directory: tmp.directory,
            events: [
              { id: EventV2.ID.make("evt_mixed_a"), aggregateID: first, seq: 0, type: "session.created", data: {} },
              { id: EventV2.ID.make("evt_mixed_b"), aggregateID: second, seq: 1, type: "session.created", data: {} },
            ],
          }),
        })

        expect(response.status).toBe(400)
        expect(yield* storedRows(first)).toBe(0)
        expect(yield* storedRows(second)).toBe(0)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "returns archived history for a session whose live events were pruned",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = { "x-opencode-directory": tmp.directory, "content-type": "application/json" }
        const anchor = yield* Session.use.create({ title: "archive-anchor" })
        const { db } = yield* Database.Service
        const now = Date.now()
        const archived = SessionID.make(`ses_archived_${now}`)
        yield* db
          .insert(SessionTable)
          .values({
            id: archived,
            project_id: anchor.projectID,
            parent_id: null,
            slug: `archived-${now}`,
            directory: tmp.directory,
            title: "archived",
            version: "test",
            time_created: now,
            time_updated: now,
          })
          .run()
        const file = Database.path()
        if (file !== ":memory:") {
          const archive = openArchive(archivePath(file))
          archiveRows(
            archive,
            [
              {
                id: `evt_archived_0_${now}`,
                aggregate_id: archived,
                seq: 0,
                type: "session.created",
                data: JSON.stringify({ sessionID: archived }),
              },
              {
                id: `evt_archived_1_${now}`,
                aggregate_id: archived,
                seq: 1,
                type: "session.updated.1",
                data: JSON.stringify({ sessionID: archived }),
              },
            ],
            now,
          )
          archive.close()
        }

        const read = (body: unknown) =>
          Effect.gen(function* () {
            const response = yield* requestInDirectory(SyncPaths.history, tmp.directory, {
              method: "POST",
              headers,
              body: JSON.stringify(body),
            })
            expect(response.status).toBe(200)
            return (yield* response.json) as Array<{ aggregate_id: string; seq: number; data: unknown }>
          })

        const all = yield* read({})
        expect(all.filter((row) => row.aggregate_id === archived).map((row) => row.seq)).toEqual([0, 1])
        const narrowed = yield* read({ [archived]: 0 })
        expect(narrowed.filter((row) => row.aggregate_id === archived).map((row) => row.seq)).toEqual([1])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  itAuth.instance(
    "accepts later contiguous replay batches",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const headers = {
          "x-opencode-directory": tmp.directory,
          "content-type": "application/json",
          authorization,
        }
        const session = yield* Session.use.create({ title: "later-replay-batches" })
        yield* Session.use.setTitle({ sessionID: session.id, title: "later-replay-updated" })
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
        const sessionRows = rows.filter((row) => row.aggregate_id === session.id)
        expect(sessionRows.length).toBeGreaterThan(0)
        const last = sessionRows.reduce((a, b) => (a.seq > b.seq ? a : b))
        const seq = last.seq + 1
        const before = yield* storedRows(session.id)
        const response = yield* requestInDirectory(SyncPaths.replay, tmp.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            directory: tmp.directory,
            events: [
              {
                id: EventV2.ID.make(`evt_chunk_${session.id}_${seq}`),
                aggregateID: session.id,
                seq,
                type: last.type,
                data: last.data,
              },
            ],
          }),
        })

        const responseBody = yield* response.text
        expect(response.status, responseBody).toBe(200)
        expect(yield* storedRows(session.id)).toBe(before + 1)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  itAuth.instance(
    "accepts an identical replay twice without adding rows",
    () =>
      Effect.gen(function* () {
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        const tmp = yield* TestInstance
        const headers = {
          "x-opencode-directory": tmp.directory,
          "content-type": "application/json",
          authorization,
        }
        const session = yield* Session.use.create({ title: "idempotent-replay" })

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
        const events = rows
          .filter((row) => row.aggregate_id === session.id)
          .map((row) => ({
            id: row.id,
            aggregateID: row.aggregate_id,
            seq: row.seq,
            type: row.type,
            data: row.data,
          }))
        expect(events.length).toBeGreaterThan(0)

        const replay = () =>
          requestInDirectory(SyncPaths.replay, tmp.directory, {
            method: "POST",
            headers,
            body: JSON.stringify({ directory: tmp.directory, events }),
          })

        const first = yield* replay()
        expect(first.status).toBe(200)
        expect(yield* first.json).toEqual({ sessionID: session.id })
        const afterFirst = yield* storedRows(session.id)

        const second = yield* replay()
        expect(second.status).toBe(200)
        expect(yield* second.json).toEqual({ sessionID: session.id })
        expect(yield* storedRows(session.id)).toBe(afterFirst)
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
