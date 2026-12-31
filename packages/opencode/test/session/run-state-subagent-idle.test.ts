// A subagent loop runs under its supervisor id (not "main") and sets the session busy each step
// (prompt.ts runLoop). When that runner goes idle the session status must return to idle too;
// otherwise a finished subagent child keeps a stale busy status and the TUI keeps spinning it.
import { describe, expect } from "bun:test"
import { Effect, Fiber, Latch } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([SessionRunState.node, SessionStatus.node]), []))

const settled = {} as SessionV1.WithParts

describe("SessionRunState subagent idle", () => {
  it.instance("a finished non-main runner leaves the session idle", () =>
    Effect.gen(function* () {
      const runState = yield* SessionRunState.Service
      const status = yield* SessionStatus.Service
      const sessionID = SessionID.make("ses_runstate_subagent_idle_0000000")
      yield* runState.ensureRunning(
        sessionID,
        "general-1",
        Effect.succeed(settled),
        status.set(sessionID, { type: "busy" }).pipe(Effect.as(settled)),
      )
      expect((yield* status.get(sessionID)).type).toBe("idle")
    }),
  )

  it.instance("a finished non-main runner keeps the session busy while another runner of it works", () =>
    Effect.gen(function* () {
      const runState = yield* SessionRunState.Service
      const status = yield* SessionStatus.Service
      const sessionID = SessionID.make("ses_runstate_subagent_busy_0000000")
      const gate = yield* Latch.make(false)
      const main = yield* runState
        .ensureRunning(sessionID, "main", Effect.succeed(settled), gate.await.pipe(Effect.as(settled)))
        .pipe(Effect.forkChild)
      yield* Effect.yieldNow
      yield* runState.ensureRunning(
        sessionID,
        "general-1",
        Effect.succeed(settled),
        status.set(sessionID, { type: "busy" }).pipe(Effect.as(settled)),
      )
      expect((yield* status.get(sessionID)).type).toBe("busy")
      yield* gate.open
      yield* Fiber.await(main)
      expect((yield* status.get(sessionID)).type).toBe("idle")
    }),
  )
})
