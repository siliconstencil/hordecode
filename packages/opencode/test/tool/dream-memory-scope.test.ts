/**
 * Dream/distill scope at the memory tool family.
 *
 * The read/glob/grep scope is enforced by the path guard (DRY). The memory
 * tools are a second door into the same tree: `memory` can be pointed at
 * another directory's project memory with an explicit scope_id, and
 * `memory_dump` lists every scope. This proves that for agent dream/distill
 * a foreign target is refused and the results are limited to the run's own
 * scope, while other agents keep the old behavior.
 *
 * Red on 3dde07b1b7: the foreign search succeeds and the dump lists the other
 * directory's memory.
 */
import { afterAll, afterEach, describe, expect } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { Cause, Effect, Exit, Layer } from "effect"
import { sql } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/storage"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { ProjectID } from "@opencode-ai/project/schema"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { Memory } from "@opencode-ai/memory"
import { SessionID, MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { Instruction } from "@/session/instruction"
import { LSP } from "@/lsp/lsp"
import { Agent } from "@/agent/agent"
import { Truncate } from "@/tool/truncate"
import { MemoryTool } from "@/tool/memory"
import { MemoryDumpTool } from "@/tool/memory-dump"
import { MemoryAddTool } from "@/tool/memory-add"
import { InstanceState } from "@/effect/instance-state"
import { ProviderTest } from "../fake/provider"
import { disposeAllInstances, provideInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

type Row = {
  id: number
  path: string
  scope: string
  scope_id: string
  type: string
  snippet: string
  score: number
  body: string
}

const rows: Row[] = []

const scopeMatch = (
  row: Row,
  input: { scope?: string; scope_id?: string; defaultProjectId?: string },
): boolean => {
  if (input.scope) {
    if (input.scope === "projects" && !input.scope_id && input.defaultProjectId) {
      if (row.scope !== "projects" || row.scope_id !== input.defaultProjectId) return false
    } else if (row.scope !== input.scope) return false
  } else if (!input.scope_id && input.defaultProjectId) {
    if (row.scope !== "global" && !(row.scope === "projects" && row.scope_id === input.defaultProjectId))
      return false
  }
  if (input.scope_id && row.scope_id !== input.scope_id) return false
  return true
}

// The memory service is faked: the unit under test is the tool layer's scope
// enforcement, not the FTS query. The fake mirrors the service's scope rules
// (packages/memory/src/service.ts:344-356).
const memoryLayer = Layer.succeed(
  Memory.Service,
  {
    root: () => Effect.succeed(Global.Path.memory),
    reconcile: () => Effect.succeed({ indexed: 0, pruned: 0 }),
    search: (input: { scope?: string; scope_id?: string; defaultProjectId?: string }) =>
      Effect.succeed(
        rows.filter((row) => scopeMatch(row, input)).map(({ body: _body, ...rest }) => ({ ...rest })),
      ),
    searchWithMode: (input: { scope?: string; scope_id?: string; defaultProjectId?: string }) =>
      Effect.succeed({
        mode: "bm25",
        hits: rows.filter((row) => scopeMatch(row, input)).map(({ body: _body, ...rest }) => ({ ...rest })),
      }),
    status: () => Effect.succeed({ total: rows.length }),
    dump: (input?: { limit?: number; offset?: number }) =>
      Effect.succeed({
        nodes: rows.map((row) => ({
          id: row.id,
          path: row.path,
          scope: row.scope,
          scope_id: row.scope_id,
          type: row.type,
          body: row.body,
        })),
        total: rows.length,
        limit: input?.limit ?? 100,
        offset: input?.offset ?? 0,
        edges: [],
      }),
    gc: () => Effect.succeed({ removedRetention: 0, removedDuplicates: 0, removedOrphans: 0, totalRemoved: 0 }),
    add: (input: { scope: string; scope_id: string; type: string }) =>
      Effect.succeed({ ok: true, id: rows.length + 1, scope: input.scope, scope_id: input.scope_id }),
    update: () => Effect.succeed({ ok: true, id: 1 }),
    saveSession: () => Effect.succeed({ ok: true, id: 1 }),
  } as unknown as Memory.Interface,
)

const sessionLayer = Layer.succeed(Session.Service, {
  get: () => Effect.succeed(undefined),
} as unknown as Session.Interface)

const root = mkdtempSync(path.join(tmpdir(), "drm-memory-scope-"))
const B = path.join(root, "plain-b")
mkdirSync(B, { recursive: true })
const linkA = path.join(root, "link-a-memory")
const linkB = path.join(root, "link-b-memory")
const created: string[] = []

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  for (const file of created) rmSync(file, { recursive: true, force: true })
})

afterEach(async () => {
  rows.length = 0
  Database.use((db) => {
    db.run(sql`DELETE FROM session WHERE id IN ('ses_drm_a', 'ses_drm_b')`)
  })
  await disposeAllInstances()
})

const toolLayer = () =>
  AppNodeBuilder.build(
    LayerNode.group([
      Agent.node,
      FSUtil.node,
      CrossSpawnSpawner.node,
      Instruction.node,
      LSP.node,
      Ripgrep.node,
      Truncate.node,
    ]),
  )

const it = testEffect(
  Layer.mergeAll(toolLayer(), memoryLayer, sessionLayer, ProviderTest.fake().layer, testInstanceStoreLayer),
)

const ctx = (agent: string) => ({
  sessionID: SessionID.make("ses_drm_a"),
  messageID: MessageID.make("msg_drm"),
  callID: "",
  agent,
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

const search = (
  input: { query: string; scope?: "global" | "projects" | "sessions" | "cc" | "episodic"; scope_id?: string },
  agent = "dream",
) =>
  Effect.gen(function* () {
    const tool = yield* MemoryTool
    const instance = yield* tool.init()
    return yield* instance.execute(input, ctx(agent))
  })

const dump = (agent = "dream") =>
  Effect.gen(function* () {
    const tool = yield* MemoryDumpTool
    const instance = yield* tool.init()
    return yield* instance.execute({}, ctx(agent))
  })

const add = (
  input: { scope?: "global" | "projects" | "sessions"; scope_id?: string; type: string; body: string },
  agent = "dream",
) =>
  Effect.gen(function* () {
    const tool = yield* MemoryAddTool
    const instance = yield* tool.init()
    return yield* instance.execute(input, ctx(agent))
  })

const refused = <A, E, R>(effect: Effect.Effect<A, E, R>, pattern: RegExp) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(effect)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toMatch(pattern)
  })

describe("dream memory tool scope", () => {
  it.instance(
    "searches only the run's own memory",
    () =>
      Effect.gen(function* () {
        const ins = yield* InstanceState.context
        const dir = ins.directory
        const memory = Global.Path.memory
        const aKey = projectMemoryKey({ projectID: ins.project.id, directory: dir })
        const bKey = projectMemoryKey({ projectID: ProjectID.global, directory: B })
        const aMemory = path.join(memory, "projects", aKey, "MEMORY.md")
        const bMemory = path.join(memory, "projects", bKey, "MEMORY.md")
        const aCheckpoint = path.join(memory, "sessions", "ses_drm_a", "checkpoint.md")
        const bCheckpoint = path.join(memory, "sessions", "ses_drm_b", "checkpoint.md")
        for (const file of [aMemory, bMemory, aCheckpoint, bCheckpoint]) {
          mkdirSync(path.dirname(file), { recursive: true })
          writeFileSync(file, "SECRET-" + path.basename(path.dirname(file)) + "\n")
          created.push(file)
        }
        rmSync(linkA, { force: true })
        rmSync(linkB, { force: true })
        symlinkSync(path.dirname(aMemory), linkA)
        symlinkSync(path.dirname(bMemory), linkB)

        const now = Date.now()
        Database.use((db) => {
          db.run(
            sql`INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_drm_a', ${ins.project.id}, 'drm-a', ${dir}, 'work', 'test', ${now}, ${now})`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_drm_b', 'global', 'drm-b', ${B}, 'work', 'test', ${now}, ${now})`,
          )
        })

        rows.push(
          {
            id: 1,
            path: aMemory,
            scope: "projects",
            scope_id: aKey,
            type: "free",
            snippet: "SECRET-" + aKey,
            score: 1,
            body: "SECRET-" + aKey,
          },
          {
            id: 2,
            path: bMemory,
            scope: "projects",
            scope_id: bKey,
            type: "free",
            snippet: "SECRET-" + bKey,
            score: 1,
            body: "SECRET-" + bKey,
          },
          {
            id: 3,
            path: aCheckpoint,
            scope: "sessions",
            scope_id: "ses_drm_a",
            type: "progress",
            snippet: "SECRET-ses_drm_a",
            score: 1,
            body: "SECRET-ses_drm_a",
          },
          {
            id: 4,
            path: bCheckpoint,
            scope: "sessions",
            scope_id: "ses_drm_b",
            type: "progress",
            snippet: "SECRET-ses_drm_b",
            score: 1,
            body: "SECRET-ses_drm_b",
          },
          {
            id: 5,
            path: path.join(memory, "global", "MEMORY.md"),
            scope: "global",
            scope_id: "global",
            type: "free",
            snippet: "SECRET-global",
            score: 1,
            body: "SECRET-global",
          },
          {
            id: 6,
            path: path.join(linkA, "MEMORY.md"),
            scope: "projects",
            scope_id: aKey,
            type: "free",
            snippet: "SECRET-link-a",
            score: 1,
            body: "SECRET-link-a",
          },
          {
            id: 7,
            path: path.join(linkB, "MEMORY.md"),
            scope: "projects",
            scope_id: bKey,
            type: "free",
            snippet: "SECRET-link-b",
            score: 1,
            body: "SECRET-link-b",
          },
        )

        const own = yield* provideInstance(dir)(search({ query: "secret", scope: "projects", scope_id: aKey }))
        expect(own.output).toContain("SECRET-" + aKey)
        expect(own.output).not.toContain("SECRET-" + bKey)

        const unscoped = yield* provideInstance(dir)(search({ query: "secret" }))
        expect(unscoped.output).toContain("SECRET-" + aKey)
        expect(unscoped.output).toContain("SECRET-global")
        expect(unscoped.output).not.toContain("SECRET-" + bKey)

        const scopedSession = yield* provideInstance(dir)(
          search({ query: "secret", scope: "sessions", scope_id: "ses_drm_a" }),
        )
        expect(scopedSession.output).toContain("SECRET-ses_drm_a")
        expect(scopedSession.output).not.toContain("SECRET-ses_drm_b")

        const linked = yield* provideInstance(dir)(search({ query: "secret", scope: "projects", scope_id: aKey }))
        expect(linked.output).toContain("SECRET-link-a")
        expect(linked.output).not.toContain("SECRET-link-b")

        yield* provideInstance(dir)(
          refused(
            search({ query: "secret", scope: "projects", scope_id: bKey }),
            /may only read the memory files in this run's scope/,
          ),
        )
        yield* provideInstance(dir)(
          refused(
            search({ query: "secret", scope: "sessions", scope_id: "ses_drm_b" }),
            /may only read the memory files in this run's scope/,
          ),
        )
        yield* provideInstance(dir)(
          refused(search({ query: "secret", scope: "cc" }), /may only read the memory files in this run's scope/),
        )

        const other = yield* provideInstance(dir)(search({ query: "secret", scope: "projects", scope_id: bKey }, "build"))
        expect(other.output).toContain("SECRET-" + bKey)
      }),
    { git: true },
  )

  it.instance(
    "dumps only the run's own memory and refuses writes outside it",
    () =>
      Effect.gen(function* () {
        const ins = yield* InstanceState.context
        const dir = ins.directory
        const memory = Global.Path.memory
        const aKey = projectMemoryKey({ projectID: ins.project.id, directory: dir })
        const bKey = projectMemoryKey({ projectID: ProjectID.global, directory: B })
        const aMemory = path.join(memory, "projects", aKey, "MEMORY.md")
        const bMemory = path.join(memory, "projects", bKey, "MEMORY.md")
        for (const file of [aMemory, bMemory]) {
          mkdirSync(path.dirname(file), { recursive: true })
          if (!existsSync(file)) {
            writeFileSync(file, "SECRET-" + path.basename(path.dirname(file)) + "\n")
            created.push(file)
          }
        }

        const now = Date.now()
        Database.use((db) => {
          db.run(
            sql`INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_drm_a', ${ins.project.id}, 'drm-a', ${dir}, 'work', 'test', ${now}, ${now})`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_drm_b', 'global', 'drm-b', ${B}, 'work', 'test', ${now}, ${now})`,
          )
        })

        rows.push(
          {
            id: 1,
            path: aMemory,
            scope: "projects",
            scope_id: aKey,
            type: "free",
            snippet: "SECRET-" + aKey,
            score: 1,
            body: "SECRET-" + aKey,
          },
          {
            id: 2,
            path: bMemory,
            scope: "projects",
            scope_id: bKey,
            type: "free",
            snippet: "SECRET-" + bKey,
            score: 1,
            body: "SECRET-" + bKey,
          },
        )

        const listed = yield* provideInstance(dir)(dump())
        expect(listed.output).toContain("SECRET-" + aKey)
        expect(listed.output).not.toContain("SECRET-" + bKey)

        const other = yield* provideInstance(dir)(dump("build"))
        expect(other.output).toContain("SECRET-" + bKey)

        yield* provideInstance(dir)(
          refused(
            add({ scope: "global", type: "free", body: "SECRET-global-write" }),
            /may only write its project memory/,
          ),
        )
      }),
    { git: true },
  )
})
