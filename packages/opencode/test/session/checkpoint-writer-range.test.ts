import { markTrusted } from "@opencode-ai/project/workspace-trust"
// Delta-size range cap: a writer call must not receive an unbounded parent
// delta. A large delta is split into sequential writer calls, each bounded in
// input size, and each call advances the watermark only after it succeeds.
delete process.env["OPENCODE_DB"]

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { eq } from "drizzle-orm"
import { SessionID, MessageID, PartID } from "@opencode-ai/core/session/schema"
import { checkpointPath } from "@opencode-ai/core/session/checkpoint-paths"
import { Effect, Deferred, ManagedRuntime } from "effect"
import { pollWithTimeout } from "../lib/effect"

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
import type { Interface as SupervisorInterface, AgentOutcome, ForkContext } from "@opencode-ai/supervisor/spawn"
import type { Interface as SessionCheckpointInterface } from "@opencode-ai/core/session/checkpoint"

const RANGE_CAP_BYTES = 40 * 1024
const MODEL_CONTEXT_CAP_BYTES = 100_000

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

interface SpawnArgs {
  sessionID: SessionID
  parentSessionID: SessionID
  agentType: string
  task?: string
  model?: { providerID: string; modelID: string }
  forkContext?: ForkContext
}

interface SpawnRecord {
  args: SpawnArgs
  outcome: Deferred.Deferred<AgentOutcome>
  inheritedBytes: number
  watermarkMsgID: string
}

const spawned: SpawnRecord[] = []

const writeFreshCheckpoint = async (sessionID: SessionID) => {
  const file = checkpointPath(sessionID)
  const before = (await fs.stat(file).catch(() => undefined))?.mtimeMs ?? 0
  const next = Math.max(Date.now(), before + 20)
  await Bun.write(file, `# Checkpoint\n\n## Snapshot\nchunk ${spawned.length}\n`)
  const stamp = next / 1000
  await fs.utimes(file, stamp, stamp)
}

const stubSupervisor = {
  spawn: (args: SpawnArgs) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => writeFreshCheckpoint(args.parentSessionID))
      const outcome = yield* Deferred.make<AgentOutcome>()
      const inheritedMessages = args.forkContext?.inheritedMessages ?? []
      spawned.push({
        args,
        outcome,
        inheritedBytes: JSON.stringify(inheritedMessages).length,
        watermarkMsgID: args.forkContext?.watermarkMsgID ?? "",
      })
      return { supervisorID: `sup-${spawned.length}`, outcome }
    }),
  cancel: () => Effect.void,
  getForkContext: () => Effect.succeed(undefined),
} as unknown as SupervisorInterface

const stubPrefixCapture = ((input: { msgs: unknown[] }) =>
  Effect.succeed({
    system: [],
    tools: {},
    inheritedMessages: input.msgs.map((m) => ({ content: JSON.stringify(m) })),
    parentPermission: [] as never,
  })) as unknown as NonNullable<typeof prefixCaptureRef.current>

const proofDirs: string[] = []
const newProofDir = () => {
  const dir = mkdtempTmp("cpr-writer-range-")
  proofDirs.push(dir)
  return dir
}

const seedLargeParent = (sessionID: SessionID, dir: string, count = 11) => {
  const messageIDs: MessageID[] = []
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({ id: ProjectID.global, worktree: AbsolutePath.make(dir), sandboxes: [] })
      .onConflictDoNothing()
      .run()
    db.insert(SessionTable)
      .values({
        id: sessionID,
        project_id: ProjectID.global,
        slug: "cpr-writer-range",
        directory: dir,
        title: "cpr-writer-range-parent",
        version: "test",
        time_created: Date.now(),
        time_updated: Date.now(),
      })
      .run()
    const base = Date.now()
    for (let i = 0; i < count; i++) {
      const msgID = MessageID.make(`${sessionID}-msg-${String(i).padStart(2, "0")}`)
      messageIDs.push(msgID)
      const assistant = i === count - 1
      db.insert(MessageTable)
        .values({
          id: msgID,
          session_id: sessionID,
          agent_id: "main",
          time_created: base + i * 1000,
          time_updated: base + i * 1000,
          data: {
            role: assistant ? "assistant" : "user",
            time: { created: base + i * 1000 },
            agent: "build",
            model: { providerID: "parent", modelID: "parent-model" },
            ...(assistant ? { finish: "stop" } : {}),
          } as never,
        })
        .run()
      db.insert(PartTable)
        .values({
          id: PartID.make(`${msgID}-p1`),
          message_id: msgID,
          session_id: sessionID,
          time_created: base + i * 1000,
          time_updated: base + i * 1000,
          data: { type: "text", text: `msg-${i} ${"x".repeat(20_000)}` } as never,
        })
        .run()
    }
  })
  return { sessionID, messageIDs }
}

const promptOps = {
  cancel: () => {},
  resolvePromptParts: () => Effect.succeed(""),
  prompt: () => Effect.succeed(undefined),
}

describe("checkpoint writer delta range cap", () => {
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
    messageCount = 11,
  ) => {
    const rt = ManagedRuntime.make(AppLayer, { memoMap })
    return rt
      .runPromise(
        Effect.gen(function* () {
          yield* Effect.sync(() => {
            spawnRef.current = stubSupervisor
            prefixCaptureRef.current = stubPrefixCapture
          })
          yield* Effect.sync(() => seedLargeParent(sessionID, dir, messageCount))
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

  const readWatermark = (sessionID: SessionID) =>
    Database.use((db) =>
      db
        .select({ watermark: SessionTable.last_checkpoint_message_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get(),
    )?.watermark ?? null

  const startWriter = (sessionID: SessionID, svc: SessionCheckpointInterface) =>
    svc.tryStartCheckpointWriter({
      sessionID,
      model: { providerID: "parent", modelID: "parent-model" },
      promptOps: promptOps as never,
    })

  it("splits a large delta into bounded sequential calls and advances the watermark after each call", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_sequential_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({}))
    await runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        expect(yield* startWriter(sessionID, svc)).toBe("started")
        expect(spawned.length).toBe(1)
        let index = 0
        while (true) {
          const current = spawned[index]
          expect(current).toBeDefined()
          expect(current.inheritedBytes).toBeLessThanOrEqual(RANGE_CAP_BYTES)
          if (index > 0) {
            expect(current.args.task).toContain(`Writer call ${index + 1} of`)
            expect(current.args.task).toContain("Continue from the checkpoint on disk")
          }
          yield* Deferred.succeed(current.outcome, { status: "success" } as AgentOutcome)
          index += 1
          const step = yield* Effect.raceFirst(
            pollWithTimeout(
              Effect.sync(() => (spawned.length > index ? ("spawn" as const) : undefined)),
              "next bounded writer call was not spawned",
            ),
            svc.waitForWriterSettlement(sessionID).pipe(
              Effect.map((settled) => (settled.outcome === "success" ? ("settled" as const) : ("failed" as const))),
            ),
          )
          expect(readWatermark(sessionID)).toBe(current.watermarkMsgID as MessageID)
          if (step === "settled") break
          expect(step).toBe("spawn")
        }
        expect(spawned.length).toBeGreaterThan(1)
        const settled = yield* svc.waitForWriterSettlement(sessionID)
        expect(settled.outcome).toBe("success")
        const metadata = Database.use((db) =>
          db
            .select({ metadata: SessionTable.metadata })
            .from(SessionTable)
            .where(eq(SessionTable.parent_id, sessionID))
            .all(),
        )
        const writers = metadata.filter((row) =>
          (row.metadata as { checkpointDeltaMessages?: number } | null)?.checkpointDeltaMessages !== undefined,
        )
        expect(writers.length).toBe(spawned.length)
        for (const row of writers) {
          const m = row.metadata as { checkpointDeltaBytes: number }
          expect(m.checkpointDeltaBytes).toBeLessThanOrEqual(RANGE_CAP_BYTES)
        }
      }),
    )
  })

  it("starts after the watermark inside a long turn and starts no writer when nothing is new", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_midturn_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({}))
    await runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        // One user request followed by ten assistant steps, the first five already saved.
        const ids = Array.from({ length: 11 }, (_, i) => MessageID.make(`${sessionID}-msg-${String(i).padStart(2, "0")}`))
        yield* Effect.sync(() =>
          Database.use((db) => {
            for (const id of ids.slice(1)) {
              db.update(MessageTable)
                .set({
                  data: {
                    role: "assistant",
                    time: { created: Date.now() },
                    agent: "build",
                    providerID: "parent",
                    modelID: "parent-model",
                    finish: "tool-calls",
                  } as never,
                })
                .where(eq(MessageTable.id, id))
                .run()
            }
            db.update(SessionTable)
              .set({ last_checkpoint_message_id: ids[4] })
              .where(eq(SessionTable.id, sessionID))
              .run()
          }),
        )
        yield* Effect.promise(() => writeFreshCheckpoint(sessionID))
        expect(yield* startWriter(sessionID, svc)).toBe("started")
        const first = JSON.stringify(spawned[0].args.forkContext?.inheritedMessages)
        expect(first).toContain("msg-5 ")
        for (const saved of [0, 1, 2, 3, 4]) expect(first).not.toContain(`msg-${saved} `)

        let index = 0
        while (index < spawned.length) {
          yield* Deferred.succeed(spawned[index].outcome, { status: "success" } as AgentOutcome)
          index += 1
          yield* Effect.raceFirst(
            pollWithTimeout(
              Effect.sync(() => (spawned.length > index ? true : undefined)),
              "next writer call was not spawned",
            ),
            svc.waitForWriterSettlement(sessionID),
          )
        }
        const calls = spawned.length
        // The settlement is published just before the writer slot is released.
        yield* pollWithTimeout(
          svc.isWriterRunning(sessionID).pipe(Effect.map((running) => (running ? undefined : true))),
          "the writer slot was not released",
        )
        expect(yield* startWriter(sessionID, svc)).toBe("skipped")
        expect(spawned.length).toBe(calls)
      }),
    )
  })

  for (const [name, damage] of [
    ["missing", (file: string) => fs.rm(file)],
    ["empty", (file: string) => fs.writeFile(file, "")],
    ["unreadable", (file: string) => fs.chmod(file, 0)],
  ] as const)
    it(`a ${name} checkpoint.md is no boundary for a rebuild and is written again from the first message`, async () => {
      const dir = newProofDir()
      const sessionID = SessionID.make(`ses_cpr_${name}_${Date.now()}`)
      await markTrusted(dir)
      await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({}))
      await runWith(dir, sessionID, (svc) =>
        Effect.gen(function* () {
          const saved = MessageID.make(`${sessionID}-msg-04`)
          Database.use((db) =>
            db.update(SessionTable).set({ last_checkpoint_message_id: saved }).where(eq(SessionTable.id, sessionID)).run(),
          )
          const file = checkpointPath(sessionID)
          yield* Effect.promise(() => writeFreshCheckpoint(sessionID))
          expect(yield* svc.lastBoundary(sessionID)).toBe(saved)
          yield* Effect.promise(() => damage(file))
          expect(yield* svc.lastBoundary(sessionID)).toBeUndefined()
          if (name === "unreadable") return // the stub writer cannot write it either
          expect(yield* startWriter(sessionID, svc)).toBe("started")
          expect(JSON.stringify(spawned[0].args.forkContext?.inheritedMessages)).toContain("msg-0 ")
        }),
      )
    })

  it("scales the delta cap with the resolved writer model context limit", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_model_cap_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(
      path.join(dir, "hordecode.json"),
      JSON.stringify({ ...overrideProvider, checkpoint: { model: "override/cheap-writer" } }),
    )
    await runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        expect(yield* startWriter(sessionID, svc)).toBe("started")
        expect(spawned.length).toBe(1)
        let index = 0
        while (true) {
          const current = spawned[index]
          expect(current).toBeDefined()
          expect(current.inheritedBytes).toBeLessThanOrEqual(MODEL_CONTEXT_CAP_BYTES)
          yield* Deferred.succeed(current.outcome, { status: "success" } as AgentOutcome)
          index += 1
          const step = yield* Effect.raceFirst(
            pollWithTimeout(
              Effect.sync(() => (spawned.length > index ? ("spawn" as const) : undefined)),
              "next bounded writer call was not spawned",
            ),
            svc.waitForWriterSettlement(sessionID).pipe(
              Effect.map((settled) => (settled.outcome === "success" ? ("settled" as const) : ("failed" as const))),
            ),
          )
          expect(readWatermark(sessionID)).toBe(current.watermarkMsgID as MessageID)
          if (step === "settled") break
          expect(step).toBe("spawn")
        }
        expect(spawned.length).toBeGreaterThan(1)
        expect(spawned.some((call) => call.inheritedBytes > RANGE_CAP_BYTES)).toBe(true)
        expect((yield* svc.waitForWriterSettlement(sessionID)).outcome).toBe("success")
        const writers = Database.use((db) =>
          db
            .select({ metadata: SessionTable.metadata })
            .from(SessionTable)
            .where(eq(SessionTable.parent_id, sessionID))
            .all(),
        ).filter(
          (row) =>
            (row.metadata as { checkpointDeltaMessages?: number } | null)?.checkpointDeltaMessages !== undefined,
        )
        expect(writers.length).toBe(spawned.length)
        for (const row of writers) {
          const metadata = row.metadata as { checkpointDeltaBytes: number }
          expect(metadata.checkpointDeltaBytes).toBeLessThanOrEqual(MODEL_CONTEXT_CAP_BYTES)
        }
      }),
    )
  })

  // The idle watcher starts a run from a fiber without the app's services. The model's limits must be known there too.
  it("knows the model's context limit in a run that is started without services", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_bare_context_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(
      path.join(dir, "hordecode.json"),
      JSON.stringify({ ...overrideProvider, checkpoint: { model: "override/cheap-writer" } }),
    )
    await runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        const instance = yield* InstanceRef
        const started = yield* Effect.promise(() =>
          Effect.runPromise(startWriter(sessionID, svc).pipe(Effect.provideService(InstanceRef, instance))),
        )
        expect(started).toBe("started")
        expect(spawned[0].args.model).toMatchObject({ providerID: "override", modelID: "cheap-writer" })
        expect(spawned[0].inheritedBytes).toBeGreaterThan(RANGE_CAP_BYTES)
      }),
    )
  })

  it("hands a long delta over from its oldest message on, without leaving any out", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_slice_bound_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({}))
    await runWith(
      dir,
      sessionID,
      (svc) =>
        Effect.gen(function* () {
          expect(yield* startWriter(sessionID, svc)).toBe("started")
          expect(spawned.length).toBe(1)
          expect(spawned[0].args.task).toContain("Writer call 1 of")
          let index = 0
          while (true) {
            const current = spawned[index]
            expect(current).toBeDefined()
            yield* Deferred.succeed(current.outcome, { status: "success" } as AgentOutcome)
            index += 1
            const step = yield* Effect.raceFirst(
              pollWithTimeout(
                Effect.sync(() => (spawned.length > index ? ("spawn" as const) : undefined)),
                "next bounded writer call was not spawned",
              ),
              svc.waitForWriterSettlement(sessionID).pipe(
                Effect.map((settled) =>
                  settled.outcome === "success" ? ("settled" as const) : ("failed" as const),
                ),
              ),
            )
            expect(readWatermark(sessionID)).toBe(current.watermarkMsgID as MessageID)
            if (step === "settled") break
            expect(step).toBe("spawn")
          }
          expect(spawned.length).toBeGreaterThan(8)
          const handed = spawned.flatMap((call) =>
            [...JSON.stringify(call.args.forkContext?.inheritedMessages).matchAll(/msg-(\d+) x/g)].map((m) => Number(m[1])),
          )
          // The tail behind the boundary stays in the session; everything before it is handed over in order.
          expect(handed).toEqual(Array.from({ length: handed.length }, (_, i) => i))
          expect(handed.length).toBeGreaterThan(14)
          expect((yield* svc.waitForWriterSettlement(sessionID)).outcome).toBe("success")
        }),
      20,
    )
  })

  it("keeps the watermark at the last successful call when a later call fails", async () => {
    const dir = newProofDir()
    const sessionID = SessionID.make(`ses_cpr_failure_${Date.now()}`)
    await markTrusted(dir)
    await fs.writeFile(path.join(dir, "hordecode.json"), JSON.stringify({}))
    await runWith(dir, sessionID, (svc) =>
      Effect.gen(function* () {
        expect(yield* startWriter(sessionID, svc)).toBe("started")
        expect(spawned.length).toBe(1)
        yield* Deferred.succeed(spawned[0].outcome, { status: "success" } as AgentOutcome)
        const second = yield* pollWithTimeout(
          Effect.sync(() => spawned.at(1)),
          "second bounded writer call was not spawned",
        )
        const watermarkAfterFirst = readWatermark(sessionID)
        expect(watermarkAfterFirst).toBe(spawned[0].watermarkMsgID as MessageID)
        yield* Deferred.succeed(second.outcome, {
          status: "failure",
          error: "transient provider failure",
          failure: { kind: "other", retryable: true, name: "AI_APICallError" },
        } as AgentOutcome)
        const settled = yield* svc.waitForWriterSettlement(sessionID)
        expect(settled.outcome).toBe("failure")
        expect(spawned.length).toBe(2)
        expect(readWatermark(sessionID)).toBe(watermarkAfterFirst)
      }),
    )
  })
})
