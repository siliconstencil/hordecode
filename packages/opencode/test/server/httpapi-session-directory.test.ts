import { afterEach, describe, expect } from "bun:test"
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { mkdir, symlink } from "node:fs/promises"
import path from "node:path"
import { Config, Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter, HttpServer } from "effect/unstable/http"
import { layerWebSocketConstructorGlobal } from "effect/unstable/socket/Socket"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Database } from "@opencode-ai/core/database/database"

import { InstanceBootstrap as InstanceBootstrapService } from "../../src/project/bootstrap-service"
import { InstanceStore } from "../../src/project/instance-store"
import { Project } from "../../src/project/project"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { ExperimentalPaths } from "../../src/server/routes/instance/httpapi/groups/experimental"
import { SessionPaths } from "../../src/server/routes/instance/httpapi/groups/session"
import { WorkflowPaths } from "../../src/server/routes/instance/httpapi/groups/workflow"
import { TuiPaths } from "../../src/server/routes/instance/httpapi/groups/tui"
import { Session } from "@/session/session"
import { MessageID, SessionID, type SessionID as SessionIDType } from "../../src/session/schema"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, provideInstanceEffect, TestInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const noopBootstrapLayer = Layer.succeed(
  InstanceBootstrapService.Service,
  InstanceBootstrapService.Service.of({ run: Effect.void }),
)
const appLayer = AppNodeBuilder.build(
  LayerNode.group([InstanceStore.node, Project.node, Session.node, Database.node, Ripgrep.node, CrossSpawnSpawner.node]),
  [[InstanceStore.bootstrapNode, noopBootstrapLayer]],
)
const servedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  HttpApiApp.routes,
  { disableListenLog: true, disableLogger: true },
)
const httpApiLayer = servedRoutes.pipe(
  Layer.provide(layerWebSocketConstructorGlobal),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(NodeServices.layer),
)
const it = testEffect(Layer.mergeAll(appLayer, httpApiLayer))

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

function pathFor(template: string, params: Record<string, string>) {
  return Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), template)
}

function request(path: string, init?: RequestInit) {
  const url = new URL(path, "http://localhost")
  return HttpClientRequest.fromWeb(new Request(url, init)).pipe(
    HttpClientRequest.setUrl(url.pathname),
    HttpClient.execute,
  )
}

function responseJson(response: HttpClientResponse.HttpClientResponse) {
  return response.json
}

function responseText(response: HttpClientResponse.HttpClientResponse) {
  return response.text
}

function createSession(input?: Session.CreateInput) {
  return Session.use.create(input)
}

function createSessionIn(directory: string, input?: Session.CreateInput) {
  return InstanceStore.Service.use((store) =>
    store.provide(
      { directory },
      createSession(input).pipe(Effect.provideService(TestInstance, { directory })),
    ),
  )
}

describe("session directory isolation", () => {
  it.instance(
    "lists only sessions of the instance directory",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const other = yield* tmpdirScoped()
        const headers = { "x-opencode-directory": test.directory }

        const own = yield* createSession({ title: "own" })
        const subSession = yield* createSessionIn(sub, { title: "sub" })
        const otherSession = yield* createSessionIn(other, { title: "other" })

        const listed = (yield* request(`${SessionPaths.list}?roots=true`, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Session.Info[]
        expect(listed.map((item) => item.id)).toEqual([own.id])
        expect(listed.map((item) => item.id)).not.toContain(subSession.id)
        expect(listed.map((item) => item.id)).not.toContain(otherSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "ignores client scope and path widening",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const headers = { "x-opencode-directory": test.directory }

        const own = yield* createSession({ title: "own" })
        const subSession = yield* createSessionIn(sub, { title: "sub" })

        for (const query of [
          "scope=project&roots=true",
          "path=&roots=true",
          "path=sub&roots=true",
        ]) {
          const body = (yield* request(`${SessionPaths.list}?${query}`, { headers }).pipe(
            Effect.flatMap((response) => responseJson(response)),
          )) as Session.Info[]
          expect({ query, ids: body.map((item) => item.id) }).toEqual({ query, ids: [own.id] })
          expect(body.map((item) => item.id)).not.toContain(subSession.id)
        }

        // An explicit `directory` query selects that instance; it is addressing another
        // instance, not widening this one.
        const explicit = (yield* request(
          `${SessionPaths.list}?directory=${encodeURIComponent(sub)}&roots=true`,
          { headers },
        ).pipe(Effect.flatMap((response) => responseJson(response)))) as Session.Info[]
        expect(explicit.map((item) => item.id)).toEqual([subSession.id])
        expect(explicit.map((item) => item.id)).not.toContain(own.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses foreign session routes with a bare not found",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const subSession = yield* createSessionIn(sub, { title: "private-sub-title" })
        const other = yield* tmpdirScoped()
        const otherSession = yield* createSessionIn(other, { title: "private-other-title" })

        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const params = (sessionID: SessionIDType) => ({ sessionID })
        const routes: Array<{ name: string; path: string; init?: RequestInit }> = [
          { name: "get", path: pathFor(SessionPaths.get, params(subSession.id)) },
          { name: "messages", path: pathFor(SessionPaths.messages, params(subSession.id)) },
          { name: "message", path: pathFor(SessionPaths.message, { ...params(subSession.id), messageID: String(MessageID.ascending()) }) },
          { name: "diff", path: `${pathFor(SessionPaths.diff, params(subSession.id))}?messageID=${MessageID.ascending()}` },
          { name: "fork", path: pathFor(SessionPaths.fork, params(subSession.id)), init: { method: "POST" } },
          {
            name: "revert",
            path: pathFor(SessionPaths.revert, params(subSession.id)),
            init: { method: "POST", body: JSON.stringify({ messageID: MessageID.ascending() }) },
          },
          { name: "delete", path: pathFor(SessionPaths.remove, params(subSession.id)), init: { method: "DELETE" } },
          { name: "share", path: pathFor(SessionPaths.share, params(subSession.id)), init: { method: "POST" } },
          {
            name: "prompt",
            path: pathFor(SessionPaths.prompt, params(subSession.id)),
            init: {
              method: "POST",
              body: JSON.stringify({ agent: "build", parts: [{ type: "text", text: "hello" }] }),
            },
          },
        ]

        for (const session of [subSession, otherSession]) {
          for (const route of routes) {
            const routePath = route.path.replace(String(subSession.id), String(session.id))
            const response = yield* request(routePath, { headers, ...route.init })
            expect({ name: route.name, status: response.status }).toEqual({ name: route.name, status: 404 })
            const body = yield* responseJson(response)
            const text = JSON.stringify(body)
            expect(text).not.toContain("private-sub-title")
            expect(text).not.toContain("private-other-title")
            expect(text).not.toContain(sub)
            expect(body).toEqual({ name: "NotFoundError", data: { message: `Session not found: ${session.id}` } })
          }
        }

        const stillThere = yield* Session.use.get(subSession.id)
        expect(stillThere.id).toBe(subSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "keeps child sessions of an in-directory session reachable",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const headers = { "x-opencode-directory": test.directory }

        const parent = yield* createSession({ title: "parent" })
        const child = yield* createSessionIn(sub, { title: "child", parentID: parent.id })

        const get = yield* request(pathFor(SessionPaths.get, { sessionID: child.id }), { headers })
        expect(get.status).toBe(200)
        expect(yield* responseJson(get)).toMatchObject({ id: child.id, parentID: parent.id })

        const children = yield* request(pathFor(SessionPaths.children, { sessionID: parent.id }), { headers })
        expect(children.status).toBe(200)
        const listed = (yield* responseJson(children)) as Session.Info[]
        expect(listed.map((item) => item.id)).toContain(child.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "scopes the experimental global list to the instance directory",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const other = yield* tmpdirScoped()
        const headers = { "x-opencode-directory": test.directory }

        const own = yield* createSession({ title: "own" })
        const subSession = yield* createSessionIn(sub, { title: "sub" })
        const otherSession = yield* createSessionIn(other, { title: "other" })

        const listed = (yield* request(`${ExperimentalPaths.session}?roots=true`, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Array<{ id: string }>
        expect(listed.map((item) => item.id)).toContain(own.id)
        expect(listed.map((item) => item.id)).not.toContain(subSession.id)
        expect(listed.map((item) => item.id)).not.toContain(otherSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "hides system-spawned sessions from the list",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }

        const user = yield* createSession({ title: "user" })
        const noAgent = yield* createSession({ title: "no-agent" })
        const dream = yield* createSession({ title: "Auto Dream", agent: "dream" })
        const distill = yield* createSession({ title: "Auto Distill", agent: "distill" })
        const writer = yield* createSession({ title: "checkpoint-writer: 1-2", parentID: user.id, agent: "checkpoint-writer" })

        const roots = (yield* request(`${SessionPaths.list}?roots=true`, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Session.Info[]
        const rootIDs = roots.map((item) => item.id)
        expect(rootIDs).toContain(user.id)
        expect(rootIDs).toContain(noAgent.id)
        expect(rootIDs).not.toContain(dream.id)
        expect(rootIDs).not.toContain(distill.id)
        expect(rootIDs).not.toContain(writer.id)

        const all = (yield* request(SessionPaths.list, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Session.Info[]
        expect(all.map((item) => item.id)).not.toContain(writer.id)

        // Hordecode: `system=true` lists exactly the dream/distill roots (session list "System" group).
        const system = (yield* request(`${SessionPaths.list}?system=true`, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Session.Info[]
        expect(system.map((item) => item.id).toSorted()).toEqual([dream.id, distill.id].toSorted())
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "lists scheduled jobs for the TUI first paint",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        yield* Effect.promise(() => mkdir(path.join(test.directory, ".hordecode"), { recursive: true }))
        yield* Effect.promise(() =>
          Bun.write(
            path.join(test.directory, ".hordecode", "scheduled_tasks.json"),
            JSON.stringify({ tasks: [{ id: "saved1", cron: "0 3 * * *", prompt: "nightly", createdAt: Date.now(), recurring: true }] }),
          ),
        )
        const response = yield* request(ExperimentalPaths.cron, { headers })
        expect(response.status).toBe(200)
        const body = (yield* responseJson(response)) as Array<{ id: string }>
        expect(body.map((t) => t.id)).toContain("saved1")
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "matches the same directory through a symlinked spelling",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const real = path.join(test.directory, "real")
        const link = path.join(test.directory, "link")
        yield* Effect.promise(() => mkdir(real, { recursive: true }))
        yield* Effect.promise(() => symlink(real, link))

        const session = yield* createSessionIn(real, { title: "linked" })
        const headers = { "x-opencode-directory": link }

        const get = yield* request(pathFor(SessionPaths.get, { sessionID: session.id }), { headers })
        expect(get.status).toBe(200)

        const listed = (yield* request(`${SessionPaths.list}?roots=true`, { headers }).pipe(
          Effect.flatMap((response) => responseJson(response)),
        )) as Session.Info[]
        expect(listed.map((item) => item.id)).toContain(session.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses to list workflows of a foreign session",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const headers = { "x-opencode-directory": test.directory }

        const own = yield* createSession({ title: "own" })
        const foreign = yield* createSessionIn(sub, { title: "sub" })

        const foreignResponse = yield* request(`${WorkflowPaths.list}?sessionID=${foreign.id}`, { headers })
        expect(foreignResponse.status).toBe(404)
        expect(yield* responseJson(foreignResponse)).toEqual({
          name: "NotFoundError",
          data: { message: `Session not found: ${foreign.id}` },
        })

        const ownResponse = yield* request(`${WorkflowPaths.list}?sessionID=${own.id}`, { headers })
        expect(ownResponse.status).toBe(200)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses to select a foreign session in the tui",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const sub = path.join(test.directory, "sub")
        yield* Effect.promise(() => mkdir(sub, { recursive: true }))
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }

        const own = yield* createSession({ title: "own" })
        const foreign = yield* createSessionIn(sub, { title: "sub" })

        const foreignResponse = yield* request(TuiPaths.selectSession, {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionID: foreign.id }),
        })
        expect(foreignResponse.status).toBe(404)
        expect(yield* responseJson(foreignResponse)).toEqual({
          name: "NotFoundError",
          data: { message: `Session not found: ${foreign.id}` },
        })

        const ownResponse = yield* request(TuiPaths.selectSession, {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionID: own.id }),
        })
        expect(ownResponse.status).toBe(200)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )
})
