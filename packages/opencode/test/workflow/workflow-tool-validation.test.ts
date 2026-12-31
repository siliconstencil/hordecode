import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { Config } from "@/config/config"
import { Agent } from "@/agent/agent"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Parameters, WorkflowTool } from "@/tool/workflow"
import { MessageID, SessionID } from "@/session/schema"
import { testEffect } from "../lib/effect"

// MiMo 0.1.12 tool/workflow.ts:36-85 validates operations with a strict
// discriminated union. The host tool keeps one Effect Schema, so the contract
// is split between decode (timeout_ms, unknown keys) and execute entry
// (run_id / name-vs-script). This exercises the real WorkflowTool definition
// through Tool.define's decode wrapper; the runtime is never reached because
// every case fails validation first. Config/Truncate/Agent are mocked only to
// boot the tool, so valid-run decode uses the real Parameters schema directly.
const layer = Layer.mergeAll(
  Layer.mock(Config.Service, {
    get: () => Effect.succeed({} as never),
  }),
  Layer.mock(Truncate.Service, {
    output: (text: string) => Effect.succeed({ content: text, truncated: false } as const),
  }),
  Layer.mock(Agent.Service, {
    get: () => Effect.succeed({ name: "main" } as unknown as Agent.Info),
  }),
)

const it = testEffect(layer)

const ctx: Tool.Context = {
  sessionID: SessionID.make("ses-workflow-validation"),
  messageID: MessageID.ascending(),
  agent: "main",
  abort: new AbortController().signal,
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const getTool = Effect.gen(function* () {
  const info = yield* WorkflowTool
  return yield* info.init()
})

const executeFailure = (input: unknown) =>
  Effect.gen(function* () {
    const tool = yield* getTool
    const exit = yield* (tool.execute as (args: unknown, ctx: Tool.Context) => Effect.Effect<unknown>)(input, ctx).pipe(
      Effect.exit,
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (!Exit.isFailure(exit)) return undefined
    const die = exit.cause.reasons.find(Cause.isDieReason)
    return die?.defect
  })

describe("workflow tool per-operation validation", () => {
  it.instance("list returns runnable workflow names with a purpose through execute", () =>
    Effect.gen(function* () {
      const tool = yield* getTool
      const result = (yield* (tool.execute as (args: unknown, ctx: Tool.Context) => Effect.Effect<{ output: string; title: string }>)(
        { operation: "list" },
        ctx,
      )) as { output: string; title: string }
      expect(result.title).toStartWith("workflow list (")
      expect(result.output).toContain("- deep-research (built-in): ")
      expect(result.output).toContain("- harness (built-in): ")
      expect(result.output).toContain('operation: "run"')
    }),
  )

  it.effect("list with a run-only field fails at execute entry", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "list", name: "harness" })
      expect(String((defect as Error).message)).toContain("do not apply to list")
    }),
  )

  it.effect("status without run_id fails at execute entry", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "status" })
      expect(defect).toBeInstanceOf(Error)
      expect(String((defect as Error).message)).toContain("run_id is required")
    }),
  )

  it.effect("wait with a zero timeout fails decode", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "wait", run_id: "wf_x", timeout_ms: 0 })
      expect(defect).toBeInstanceOf(Tool.InvalidArgumentsError)
      expect(String((defect as Tool.InvalidArgumentsError).message)).toContain("timeout_ms")
    }),
  )

  it.effect("run with both name and script fails", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "run", name: "deep-research", script: "return 1" })
      expect(defect).toBeInstanceOf(Error)
      expect(String((defect as Error).message)).toContain("not both")
    }),
  )

  it.effect("run with neither name nor script fails", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "run" })
      expect(defect).toBeInstanceOf(Error)
      expect(String((defect as Error).message)).toContain("requires either")
    }),
  )

  it.effect("status with timeout_ms fails at execute entry", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "status", run_id: "wf_x", timeout_ms: 10 })
      expect(defect).toBeInstanceOf(Error)
      expect(String((defect as Error).message)).toContain("timeout_ms")
    }),
  )

  it.effect("run with run_id fails at execute entry", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "run", script: "return 1", run_id: "wf_x" })
      expect(defect).toBeInstanceOf(Error)
      expect(String((defect as Error).message)).toContain("run_id")
    }),
  )

  it.effect("an unknown key fails decode instead of being stripped", () =>
    Effect.gen(function* () {
      const defect = yield* executeFailure({ operation: "status", run_id: "wf_x", bogus_key: true })
      expect(defect).toBeInstanceOf(Tool.InvalidArgumentsError)
      expect(String((defect as Tool.InvalidArgumentsError).message)).toContain("bogus_key")
    }),
  )

  it.effect("a valid run decodes", () =>
    Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(Parameters, { onExcessProperty: "error" })({
        operation: "run",
        script: "return 1",
        async: true,
      })
      expect(decoded.operation).toBe("run")
      expect(decoded.script).toBe("return 1")
    }),
  )
})
