delete process.env["OPENCODE_DB"]

import { createHash } from "node:crypto"
import path from "node:path"
import * as fs from "node:fs/promises"
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { memoryPath } from "@opencode-ai/core/session/checkpoint-paths"
import {
  getProofDir,
  lastSpawned,
  getLastSpawnTask,
  promptOps,
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  settle,
  useCheckpointHarness,
} from "../lib/checkpoint-harness"

const keyFor = (dir: string) =>
  `dir-${createHash("sha256").update(path.resolve(dir)).digest("hex").slice(0, 12)}`

describe("checkpoint writer project-memory key", () => {
  beforeEach(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("keys a non-git project by the session directory when Instance.current is absent", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        const started = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "test", modelID: "test-model" },
          promptOps: promptOps as never,
        })
        expect(started).toBe("started")

        const key = keyFor(getProofDir())
        const expected = memoryPath(key)
        expect(getLastSpawnTask()).toContain(`MEMORY_PATH     = ${expected}`)
        expect(getLastSpawnTask()).not.toContain(memoryPath("global"))
        const exists = yield* Effect.promise(() => Bun.file(expected).exists())
        expect(exists).toBe(true)
        expect(Global.Path.memory).toBe(path.join(getProofDir(), "memory"))
      }),
    )
  })

  it("rebuild reads the directory-keyed MEMORY.md", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        const started = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "test", modelID: "test-model" },
          promptOps: promptOps as never,
        })
        expect(started).toBe("started")

        const marker = "DIRECTORY_KEY_MARKER"
        const expected = memoryPath(keyFor(getProofDir()))
        yield* Effect.promise(async () => {
          await fs.mkdir(path.dirname(expected), { recursive: true })
          await fs.writeFile(expected, `# Project memory\n\n## Rules\n- ${marker}\n`)
        })
        settle(lastSpawned()!, { status: "success" } as never)

        const context = yield* svc.renderRebuildContext(sessionID, { agentID: "main", skipWriterWait: true })
        expect(context).toContain(marker)
        expect(context).toContain("The following blocks are auto-loaded from your session memory.")
        expect(context).toContain("Memory recall protocol for this rebuild:")
        expect(context).toContain("Don't ask the user about something memory may already record.")
      }),
    )
  })
})
