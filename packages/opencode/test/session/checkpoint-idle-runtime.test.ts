delete process.env["OPENCODE_DB"]

import { recentCheckpointNotices } from "@opencode-ai/core/session/checkpoint"
import { describe, it, expect, beforeAll, afterEach } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { ProjectID } from "@opencode-ai/project/schema"
import { Database } from "@opencode-ai/core/storage"
import { PartTable } from "@opencode-ai/core/session/sql"
import {
  useCheckpointHarness,
  resetCheckpointHarness,
  runWithCheckpointAndStatus,
  seedParent,
  appendUserMessage,
  appendAssistantToolMessage,
  lastSpawned,
  pollWithTimeout,
  readWriterTrigger,
} from "../lib/checkpoint-harness"
import { setIdleStartGraceMs, IDLE_START_GRACE_MS } from "@opencode-ai/core/session/checkpoint"

describe("idle checkpoint live trigger", () => {
  beforeAll(() => {
    useCheckpointHarness()
    setIdleStartGraceMs(0)
  })
  afterEach(() => {
    resetCheckpointHarness()
    setIdleStartGraceMs(0)
  })

  it("keeps the TUI idle start grace longer than the TUI exit window", async () => {
    // packages/tui/src/exit-intent.ts CTRL_C_EXIT_WINDOW_MS (2 s) plus the
    // measured busy exit (up to 1.5 s).
    expect(IDLE_START_GRACE_MS).toBeGreaterThan(2_000 + 1_500)
  })

  it("waits the idle start grace before it starts a writer", async () => {
    setIdleStartGraceMs(1_500)
    await runWithCheckpointAndStatus((svc, status) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() =>
          seedParent({ projectID: ProjectID.make(process.cwd()), directory: process.cwd() }),
        )
        yield* Effect.sync(() => {
          appendUserMessage(sessionID)
          appendAssistantToolMessage(sessionID)
        })
        yield* Effect.sleep("100 millis")
        yield* status.set(sessionID, { type: "idle" })
        // Inside the grace: an exit here would find no writer to pay for.
        yield* Effect.sleep("700 millis")
        expect(lastSpawned()).toBeUndefined()
        expect(yield* svc.isWriterRunning(sessionID)).toBe(false)
        yield* pollWithTimeout(
          Effect.sync(() => (lastSpawned() ? (true as const) : undefined)),
          "idle checkpoint writer never spawned after the grace",
          "30 seconds",
        )
        expect(readWriterTrigger(sessionID)).toBe("idle")
      }),
    )
  })

  it("starts the writer when live SessionStatus publishes idle through EventV2", async () => {
    await runWithCheckpointAndStatus((svc, status) =>
      Effect.gen(function* () {
        // The idle trigger runs outside the body's InstanceRef, so it falls
        // back to the runtime's process cwd. Seed under that same project so
        // the writer child session's project FK resolves.
        const { sessionID } = yield* Effect.sync(() =>
          seedParent({ projectID: ProjectID.make(process.cwd()), directory: process.cwd() }),
        )
        yield* Effect.sync(() => {
          appendUserMessage(sessionID)
          appendAssistantToolMessage(sessionID)
        })

        // Let the layer's EventV2 subscription fiber start before publishing.
        yield* Effect.sleep("100 millis")
        yield* status.set(sessionID, { type: "idle" })

        yield* pollWithTimeout(
          Effect.sync(() => (lastSpawned() ? (true as const) : undefined)),
          "idle checkpoint writer never spawned",
          "30 seconds",
        )
        const running = yield* svc.isWriterRunning(sessionID)
        expect(running).toBe(true)
        expect(readWriterTrigger(sessionID)).toBe("idle")
      }),
    )
  })

  it("tells the user nothing when idle starts a background checkpoint write", async () => {
    await runWithCheckpointAndStatus((_svc, status) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() =>
          seedParent({ projectID: ProjectID.make(process.cwd()), directory: process.cwd() }),
        )
        yield* Effect.sync(() => {
          appendUserMessage(sessionID)
          appendAssistantToolMessage(sessionID)
        })

        yield* Effect.sleep("100 millis")
        yield* status.set(sessionID, { type: "idle" })

        yield* pollWithTimeout(
          Effect.sync(() => lastSpawned()),
          "idle checkpoint writer did not start",
          "30 seconds",
        )
        yield* Effect.sleep("100 millis")
        expect(recentCheckpointNotices.get(sessionID)).toBeUndefined()
      }),
    )
  })

  it("never writes idle-path logs to the console (they paint over the TUI)", async () => {
    const seen: string[] = []
    const methods = ["log", "info", "warn", "error", "debug"] as const
    const saved = methods.map((m) => console[m])
    for (const m of methods)
      console[m] = (...args: unknown[]) => {
        seen.push(args.map(String).join(" "))
      }
    try {
      await runWithCheckpointAndStatus((_svc, status) =>
        Effect.gen(function* () {
          const { sessionID } = yield* Effect.sync(() =>
            seedParent({ projectID: ProjectID.make(process.cwd()), directory: process.cwd() }),
          )
          yield* Effect.sync(() => {
            appendUserMessage(sessionID)
            appendAssistantToolMessage(sessionID)
          })
          yield* Effect.sleep("100 millis")
          yield* status.set(sessionID, { type: "idle" })
          yield* pollWithTimeout(
            Effect.sync(() => (lastSpawned() ? (true as const) : undefined)),
            "idle checkpoint writer never spawned",
            "30 seconds",
          )
        }),
      )
    } finally {
      methods.forEach((m, i) => (console[m] = saved[i] as never))
    }
    expect(seen.filter((line) => line.includes("created"))).toEqual([])
  })

  it("does not start a writer for a Q&A-only delta (user turns without tool calls)", async () => {
    await runWithCheckpointAndStatus((_svc, status) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() =>
          seedParent({ projectID: ProjectID.make(process.cwd()), directory: process.cwd() }),
        )
        yield* Effect.sync(() => {
          appendUserMessage(sessionID)
          appendUserMessage(sessionID)
          appendUserMessage(sessionID)
          appendAssistantToolMessage(sessionID, 1)
        })
        yield* Effect.sleep("100 millis")
        yield* status.set(sessionID, { type: "idle" })
        yield* Effect.sleep("700 millis")
        expect(lastSpawned()).toBeUndefined()
      }),
    )
  })

  it("does not start a writer for a child session", async () => {
    await runWithCheckpointAndStatus((_svc, status) =>
      Effect.gen(function* () {
        const scope = { projectID: ProjectID.make(process.cwd()), directory: process.cwd() }
        const parent = yield* Effect.sync(() => seedParent(scope))
        const child = yield* Effect.sync(() => seedParent({ ...scope, parentID: parent.sessionID }))
        yield* Effect.sync(() => {
          appendUserMessage(child.sessionID)
          appendAssistantToolMessage(child.sessionID)
        })

        yield* Effect.sleep("100 millis")
        yield* status.set(child.sessionID, { type: "idle" })
        yield* Effect.sleep("500 millis")

        expect(lastSpawned()).toBeUndefined()
      }),
    )
  })

  it("does not start a writer for an auto curator session", async () => {
    await runWithCheckpointAndStatus((_svc, status) =>
      Effect.gen(function* () {
        const scope = { projectID: ProjectID.make(process.cwd()), directory: process.cwd() }
        const curator = yield* Effect.sync(() => seedParent({ ...scope, title: "Auto Dream" }))
        yield* Effect.sync(() => {
          appendUserMessage(curator.sessionID)
          appendAssistantToolMessage(curator.sessionID)
        })

        yield* Effect.sleep("100 millis")
        yield* status.set(curator.sessionID, { type: "idle" })
        yield* Effect.sleep("500 millis")

        expect(lastSpawned()).toBeUndefined()
      }),
    )
  })

  it("does not start a writer for a system agent session", async () => {
    await runWithCheckpointAndStatus((_svc, status) =>
      Effect.gen(function* () {
        const scope = { projectID: ProjectID.make(process.cwd()), directory: process.cwd() }
        const manual = yield* Effect.sync(() => seedParent({ ...scope, agent: "dream" }))
        yield* Effect.sync(() => {
          appendUserMessage(manual.sessionID)
          appendAssistantToolMessage(manual.sessionID)
        })

        yield* Effect.sleep("100 millis")
        yield* status.set(manual.sessionID, { type: "idle" })
        yield* Effect.sleep("500 millis")

        expect(lastSpawned()).toBeUndefined()
      }),
    )
  })
})

describe("idle start grace wiring", () => {
  it("the TUI worker sets the idle start grace; headless paths keep 0", async () => {
    const worker = await Bun.file(new URL("../../src/cli/tui/worker.ts", import.meta.url)).text()
    expect(worker).toContain("setIdleStartGraceMs(IDLE_START_GRACE_MS)")
    const run = await Bun.file(new URL("../../src/cli/cmd/run.ts", import.meta.url)).text()
    expect(run).not.toContain("setIdleStartGraceMs")
  })
})
