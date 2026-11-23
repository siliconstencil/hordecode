// End-to-end writer model selection: a real config file is decoded by the
// runtime config service and drives the model passed to supervisor.spawn.
// Harness mirrors checkpoint-child-session.test.ts (the only layer wiring that
// provides the circular Storage/Config graphs).
delete process.env["OPENCODE_DB"]

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import fs from "fs/promises"
import { eq } from "drizzle-orm"
import path from "path"
import { SessionID, MessageID, PartID } from "@opencode-ai/core/session/schema"
import { Effect, Deferred, ManagedRuntime } from "effect"

const { SessionCheckpoint } = await import("@opencode-ai/core/session/checkpoint")
const { AppLayer } = await import("@/effect/app-runtime")
const { SessionTable, MessageTable, PartTable } = await import("@opencode-ai/core/session/sql")
const { ProjectTable } = await import("@opencode-ai/core/project/sql")
const { ProjectID } = await import("@opencode-ai/project/schema")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { Database } = await import("@opencode-ai/core/storage")
const { Global } = await import("@opencode-ai/core/global")
const { InstanceRef, WorkspaceRef } = await import("@/effect/instance-ref")
const { spawnRef } = await import("@opencode-ai/supervisor/spawn-ref")
const { prefixCaptureRef } = await import("@opencode-ai/core/session/prefix-capture-ref")
const { memoMap } = await import("@opencode-ai/core/effect/memo-map")
const { mkdtempTmp } = await import("../fixture/fixture")
import type { Interface as SupervisorInterface, AgentOutcome } from "@opencode-ai/supervisor/spawn"
import type { Interface as SessionCheckpointInterface } from "@opencode-ai/core/session/checkpoint"

interface SpawnArgs {
  sessionID: SessionID
  parentSessionID: SessionID
  agentType: string
  model?: { providerID: string; modelID: string }
}

interface SpawnRecord {
  args: SpawnArgs
  outcome: Deferred.Deferred<AgentOutcome>
}

const spawned: SpawnRecord[] = []
const stubSupervisor = {
  spawn: (args: SpawnArgs) =>
    Effect.gen(function* () {
      const outcome = yield* Deferred.make<AgentOutcome>()
      spawned.push({ args, outcome })
      return { supervisorID: `sup-${spawned.length}`, outcome }
    }),
  cancel: () => Effect.void,
  getForkContext: () => Effect.succeed(undefined),
} as unknown as SupervisorInterface

const stubPrefixCapture = (() =>
  Effect.succeed({
    system: [],
    tools: {},
    inheritedMessages: [],
    parentPermission: [] as never,
  })) as unknown as NonNullable<typeof prefixCaptureRef.current>

const proofDirs: string[] = []
const newProofDir = () => {
  const dir = mkdtempTmp("cpm-writer-model-")
  proofDirs.push(dir)
  return dir
}

const seedParent = (sessionID: SessionID, dir: string) =>
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
      .onConflictDoNothing()
      .run()
    db.insert(SessionTable)
      .values({
        id: sessionID,
        project_id: ProjectID.global,
        slug: "cpm-writer-model",
        directory: dir,
        title: "cpm-writer-model-parent",
        version: "test",
        time_created: Date.now(),
        time_updated: Date.now(),
      })
      .run()
    const msgID = MessageID.make(`${sessionID}-msg-1`)
    db.insert(MessageTable)
      .values({
        id: msgID,
        session_id: sessionID,
        agent_id: "main",
        time_created: Date.now(),
        time_updated: Date.now(),
        data: {
          role: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: "parent", modelID: "parent-model" },
        } as never,
      })
      .run()
    db.insert(PartTable)
      .values({
        id: PartID.make(`${msgID}-p1`),
        message_id: msgID,
        session_id: sessionID,
        time_created: Date.now(),
        time_updated: Date.now(),
        data: { type: "text", text: "seed" } as never,
      })
      .run()
  })

const promptOps = {
  cancel: () => {},
  resolvePromptParts: () => Effect.succeed(""),
  prompt: () => Effect.succeed(undefined),
}

const writeConfig = async (dir: string, config: unknown) => {
  await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify(config))
}

const overrideProvider = {
  provider: {
    override: {
      name: "Override",
      id: "override",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "cheap-writer": {
          id: "cheap-writer",
          name: "Cheap Writer",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100_000, output: 10_000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: { apiKey: "test-key", baseURL: "http://localhost:1/v1" },
    },
  },
}

describe("checkpoint writer model setting (fork behavioral)", () => {
  const originalMemory = Global.Path.memory
  afterAll(() => {
    Object.assign(Global.Path, { memory: originalMemory })
  })

  beforeAll(() => {
    Object.assign(Global.Path, { memory: path.join(newProofDir(), "memory") })
    spawnRef.current = stubSupervisor
    prefixCaptureRef.current = stubPrefixCapture
  })

  afterEach(() => {
    spawnRef.current = undefined
    prefixCaptureRef.current = undefined
    for (const s of spawned) {
      Effect.runPromise(Deferred.succeed(s.outcome, { status: "cancelled" } as AgentOutcome)).catch(() => {})
    }
    spawned.length = 0
  })

  const runWith = <A, E>(
    dir: string,
    sessionID: SessionID,
    body: (svc: SessionCheckpointInterface) => Effect.Effect<A, E, never>,
  ) => {
    const rt = ManagedRuntime.make(AppLayer, { memoMap })
    return rt
      .runPromise(
        Effect.gen(function* () {
          yield* Effect.sync(() => {
            spawnRef.current = stubSupervisor
            prefixCaptureRef.current = stubPrefixCapture
          })
          yield* Effect.sync(() => seedParent(sessionID, dir))
          const svc = yield* SessionCheckpoint.Service
          return yield* body(svc)
        }).pipe(
          Effect.provideService(InstanceRef, {
            directory: dir,
            worktree: dir,
            project: {
              id: ProjectID.global,
              worktree: dir,
              time: { created: Date.now(), updated: Date.now() },
              sandboxes: [],
            },
          }),
          Effect.provideService(WorkspaceRef, undefined),
        ),
      )
      .finally(() => rt.dispose())
  }

  const startWriter = (dir: string, sessionID: SessionID) =>
    runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        const outcome = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "parent", modelID: "parent-model" },
          promptOps: promptOps as never,
        })
        expect(outcome).toBe("started")
        expect(spawned.length).toBe(1)
        return spawned[0].args.model
      }),
    )

  it("uses checkpoint.model when configured", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpm_override_${Date.now()}`)
    await writeConfig(dir, { ...overrideProvider, checkpoint: { model: "override/cheap-writer" } })
    expect(await startWriter(dir, sessionID)).toEqual({ providerID: "override", modelID: "cheap-writer" })
  })

  it("uses the parent model when checkpoint.model is absent", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpm_absent_${Date.now()}`)
    await writeConfig(dir, {})
    expect(await startWriter(dir, sessionID)).toEqual({ providerID: "parent", modelID: "parent-model" })
  })

  it("falls back to the parent model when checkpoint.model is malformed", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpm_invalid_${Date.now()}`)
    await writeConfig(dir, { checkpoint: { model: "not-a-model" } })
    expect(await startWriter(dir, sessionID)).toEqual({ providerID: "parent", modelID: "parent-model" })
  })

  it("falls back to the parent model when checkpoint.model is unknown", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpm_unknown_${Date.now()}`)
    await writeConfig(dir, { checkpoint: { model: "nope/does-not-exist" } })
    expect(await startWriter(dir, sessionID)).toEqual({ providerID: "parent", modelID: "parent-model" })
  })
})
