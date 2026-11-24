/**
 * Dream/distill read scope at the read tool.
 *
 * The prompt already lists the scope; this proves read enforces it. A dream
 * run in directory A may read its own project memory and its scoped session
 * checkpoint, not directory B's project memory or checkpoint. A symlinked
 * spelling of A's project memory is admitted. Red on 55d36e381b: without the
 * guard, the B reads succeed.
 */
import { afterAll, afterEach, describe, expect } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs"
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
import { SessionID, MessageID } from "@/session/schema"
import { Instruction } from "@/session/instruction"
import { LSP } from "@/lsp/lsp"
import { Provider } from "@/provider/provider"
import { Agent } from "@/agent/agent"
import { Truncate } from "@/tool/truncate"
import { ReadTool } from "@/tool/read"
import { InstanceState } from "@/effect/instance-state"
import { ProviderTest } from "../fake/provider"
import { disposeAllInstances, provideInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const root = mkdtempSync(path.join(tmpdir(), "dry-read-scope-"))
const B = path.join(root, "plain-b")
mkdirSync(B, { recursive: true })
const linkA = path.join(root, "link-a-memory")

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

afterEach(async () => {
  Database.use((db) => {
    db.run(sql`DELETE FROM session WHERE id IN ('ses_dry_a', 'ses_dry_b')`)
  })
  await disposeAllInstances()
})

const readLayer = () =>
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

const it = testEffect(Layer.mergeAll(readLayer(), ProviderTest.fake().layer, testInstanceStoreLayer))

const ctx = {
  sessionID: SessionID.make("ses_dry_a"),
  messageID: MessageID.make("msg_dry"),
  callID: "",
  agent: "dream",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const run = Effect.fn("DreamReadScope.run")(function* (filePath: string) {
  const tool = yield* ReadTool
  const instance = yield* tool.init()
  return yield* instance.execute({ filePath }, ctx)
})

const denied = (filePath: string) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(run(filePath))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toMatch(/only read the memory files in this run's scope/)
  })

describe("dream read scope", () => {
  it.instance(
    "reads its own memory but not another directory's",
    () =>
      Effect.gen(function* () {
        const ins = yield* InstanceState.context
        const dir = ins.directory
        writeFileSync(path.join(dir, "README.md"), "source\n")
        const memory = Global.Path.memory
        const aKey = projectMemoryKey({ projectID: ins.project.id, directory: dir })
        const bKey = projectMemoryKey({ projectID: ProjectID.global, directory: B })
        const aMemory = path.join(memory, "projects", aKey, "MEMORY.md")
        const bMemory = path.join(memory, "projects", bKey, "MEMORY.md")
        const aCheckpoint = path.join(memory, "sessions", "ses_dry_a", "checkpoint.md")
        const bCheckpoint = path.join(memory, "sessions", "ses_dry_b", "checkpoint.md")
        for (const file of [aMemory, bMemory, aCheckpoint, bCheckpoint]) {
          mkdirSync(path.dirname(file), { recursive: true })
          writeFileSync(file, "SECRET-" + path.basename(path.dirname(file)) + "\n")
        }
        rmSync(linkA, { force: true })
        symlinkSync(path.dirname(aMemory), linkA)

        const now = Date.now()
        Database.use((db) => {
          db.run(
            sql`INSERT OR IGNORE INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('global', '/', 1, 1, '[]')`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_dry_a', ${ins.project.id}, 'dry-a', ${dir}, 'work', 'test', ${now}, ${now})`,
          )
          db.run(
            sql`INSERT OR REPLACE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_dry_b', 'global', 'dry-b', ${B}, 'work', 'test', ${now}, ${now})`,
          )
        })

        const own = yield* provideInstance(dir)(run(aMemory))
        expect(own.output).toContain("SECRET-" + aKey)

        const scoped = yield* provideInstance(dir)(run(aCheckpoint))
        expect(scoped.output).toContain("SECRET-ses_dry_a")

        const linked = yield* provideInstance(dir)(run(path.join(linkA, "MEMORY.md")))
        expect(linked.output).toContain("SECRET-" + aKey)

        const outside = yield* provideInstance(dir)(run(path.join(dir, "README.md")))
        expect(outside.output).toBeDefined()

        yield* provideInstance(dir)(denied(bMemory))
        yield* provideInstance(dir)(denied(bCheckpoint))
      }),
    { git: true },
  )
})
