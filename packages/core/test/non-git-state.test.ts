/**
 * Non-git state gate: saved permissions and project memory are keyed by the
 * exact non-git directory, not by the shared `global` project id.
 *
 * The product canonicalizes a directory once at the instance boundary
 * (packages/project/src/instance.ts `AppFileSystem.resolve`), so a symlink is
 * the same key as its target. This gate pins three surfaces:
 *   1. a saved permission granted in D1 is not applied in D2 and is applied via
 *      the symlink L -> D1;
 *   2. project memory keys for D1 and L are equal and differ from D2;
 *   3. a git project keeps the project id key and does not see the non-git rows.
 *
 * Package: core. PermissionSaved/PermissionV2 (packages/core/src/permission)
 * and the project-memory key (packages/core/src/session/checkpoint-paths.ts)
 * live here, and the checkpoint writer/reader consume the same key at
 * packages/core/src/session/checkpoint.ts:942-948 and 1732-1746.
 */
import { afterAll, expect, test } from "bun:test"
import { Deferred, Effect, Fiber, Layer, Scope } from "effect"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { AgentV2 } from "@opencode-ai/core/agent"
import { Database } from "@opencode-ai/core/database/database"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { EventV2 } from "@opencode-ai/core/event"
import { Location } from "@opencode-ai/core/location"
import { PermissionV2 } from "@opencode-ai/core/permission"
import { PermissionSaved } from "@opencode-ai/core/permission/saved"
import { Project } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionStore } from "@opencode-ai/core/session/store"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { AppFileSystem } from "@opencode-ai/shared/filesystem"

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), "non-git-state-"))
const DB = path.join(TMP, "state.db")
const D1_RAW = path.join(TMP, "d1")
const D2_RAW = path.join(TMP, "d2")
const G_RAW = path.join(TMP, "git-g")
const L_RAW = path.join(TMP, "link-d1")

await fs.mkdir(D1_RAW)
await fs.mkdir(D2_RAW)
await fs.mkdir(G_RAW)
await fs.symlink(D1_RAW, L_RAW)

const D1 = AppFileSystem.resolve(D1_RAW)
const D2 = AppFileSystem.resolve(D2_RAW)
const G = AppFileSystem.resolve(G_RAW)
const L = AppFileSystem.resolve(L_RAW)

const GIT = Project.ID.make("prj_non_git_state_git")
const SES_D1 = SessionV2.ID.make("ses_non_git_d1")
const SES_D2 = SessionV2.ID.make("ses_non_git_d2")
const SES_G = SessionV2.ID.make("ses_non_git_g")

const database = Database.layerFromPath(DB)
const services = LayerNode.group([
  Database.node,
  EventV2.node,
  SessionStore.node,
  PermissionSaved.node,
  AgentV2.node,
  PermissionV2.node,
])

function layerAt(input: { directory: string; projectID: typeof Project.ID.global | typeof GIT; vcs?: Project.Vcs }) {
  return AppNodeBuilder.build(services, [
    [Database.node, database],
    [
      Location.node,
      Layer.succeed(
        Location.Service,
        Location.Service.of({
          directory: AbsolutePath.make(input.directory),
          project: { id: input.projectID, directory: AbsolutePath.make(input.directory) },
          vcs: input.vcs,
        }),
      ),
    ],
  ])
}

const D1_LAYER = layerAt({ directory: D1, projectID: Project.ID.global })
const D2_LAYER = layerAt({ directory: D2, projectID: Project.ID.global })
const L_LAYER = layerAt({ directory: L, projectID: Project.ID.global })
const G_LAYER = layerAt({ directory: G, projectID: GIT, vcs: { type: "git", store: AbsolutePath.make(G) } })

const run = <A, E, R>(layer: Layer.Layer<R, never, never>, effect: Effect.Effect<A, E, R | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(layer)))

const setRules = Effect.gen(function* () {
  const agents = yield* AgentV2.Service
  yield* agents.transform((editor) =>
    editor.update(AgentV2.ID.make("test"), (agent) => {
      agent.permissions = []
    }),
  )
})

const setup = Effect.gen(function* () {
  yield* setRules
  const { db } = yield* Database.Service
  yield* db
    .insert(ProjectTable)
    .values([
      { id: Project.ID.global, worktree: AbsolutePath.make(D1), sandboxes: [] },
      { id: GIT, worktree: AbsolutePath.make(G), sandboxes: [] },
    ])
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values([
      {
        id: SES_D1,
        project_id: Project.ID.global,
        slug: "d1",
        directory: D1,
        title: "d1",
        version: "test",
        agent: "test",
      },
      {
        id: SES_D2,
        project_id: Project.ID.global,
        slug: "d2",
        directory: D2,
        title: "d2",
        version: "test",
        agent: "test",
      },
      { id: SES_G, project_id: GIT, slug: "g", directory: G, title: "g", version: "test", agent: "test" },
    ])
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie)
})

function assertion(sessionID: SessionV2.ID, resource = "src/index.ts", input: Partial<PermissionV2.AssertInput> = {}) {
  return {
    id: PermissionV2.ID.create(),
    sessionID,
    action: "read",
    resources: [resource],
    ...input,
  } satisfies PermissionV2.AssertInput
}

const save = (sessionID: SessionV2.ID, resource = "src/index.ts") =>
  Effect.gen(function* () {
    yield* setRules
    const service = yield* PermissionV2.Service
    const events = yield* EventV2.Service
    const asked = yield* Deferred.make<PermissionV2.Request>()
    const unsubscribe = yield* events.listen((event) =>
      event.type === PermissionV2.Event.Asked.type
        ? Deferred.succeed(asked, event.data as PermissionV2.Request).pipe(Effect.asVoid)
        : Effect.void,
    )
    yield* Effect.addFinalizer(() => unsubscribe)
    const saveResource = resource.replace(/[^/]+$/, "*")
    const fiber = yield* service.assert(assertion(sessionID, resource, { save: [saveResource] })).pipe(Effect.forkScoped)
    const request = yield* Deferred.await(asked)
    yield* service.reply({ requestID: request.id, reply: "always" })
    yield* Fiber.join(fiber)
    return yield* service.ask(assertion(sessionID, resource))
  })

const ask = (sessionID: SessionV2.ID, resource = "src/index.ts") =>
  Effect.gen(function* () {
    yield* setRules
    const service = yield* PermissionV2.Service
    return yield* service.ask(assertion(sessionID, resource))
  })

afterAll(async () => {
  await fs.rm(TMP, { recursive: true, force: true })
})

test("saved permissions are per-directory and symlink-stable", async () => {
  await run(D1_LAYER, setup)

  expect((await run(D1_LAYER, save(SES_D1))).effect).toBe("allow")
  expect((await run(D2_LAYER, ask(SES_D2))).effect).toBe("ask")
  expect((await run(L_LAYER, ask(SES_D1))).effect).toBe("allow")

  const rows = await run(D1_LAYER, Effect.gen(function* () {
    const saved = yield* PermissionSaved.Service
    return yield* saved.list({ projectID: Project.ID.global, directory: D1 })
  }))
  expect(rows).toMatchObject([{ projectID: Project.ID.global, directory: D1, action: "read", resource: "src/*" }])
})

test("a git project keeps the project key and does not see non-git rows", async () => {
  await run(D1_LAYER, setup)
  expect((await run(G_LAYER, ask(SES_G))).effect).toBe("ask")
  expect((await run(G_LAYER, save(SES_G, "git-only/x.ts"))).effect).toBe("allow")
  expect((await run(D1_LAYER, ask(SES_D1, "git-only/x.ts"))).effect).toBe("ask")

  const rows = await run(G_LAYER, Effect.gen(function* () {
    const saved = yield* PermissionSaved.Service
    return yield* saved.list({ projectID: GIT })
  }))
  expect(rows).toMatchObject([{ projectID: GIT, action: "read", resource: "git-only/*" }])
  expect(rows[0]?.directory).toBeUndefined()
})

test("project memory keys are per-directory and symlink-stable", () => {
  const d1 = projectMemoryKey({ projectID: Project.ID.global, directory: D1 })
  const d2 = projectMemoryKey({ projectID: Project.ID.global, directory: D2 })
  const l = projectMemoryKey({ projectID: Project.ID.global, directory: L })
  const g = projectMemoryKey({ projectID: GIT, directory: G })

  expect(l).toBe(d1)
  expect(d2).not.toBe(d1)
  expect(g).toBe(GIT)
  expect(g).not.toBe(d1)
})
