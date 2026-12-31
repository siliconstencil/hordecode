import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Effect, Layer } from "effect"
import path from "path"
import { Shell } from "@opencode-ai/core/shell"
import { ShellTool } from "../../src/tool/shell"
import { provideInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { Truncate } from "@/tool/truncate"
import { SessionID, MessageID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Plugin } from "../../src/plugin"
import { testEffect } from "../lib/effect"
import { Tool } from "@/tool/tool"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Config } from "@/config/config"
import { Agent } from "../../src/agent/agent"
import { Git } from "@/git"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"

const shellLayer = Layer.mergeAll(
  AppNodeBuilder.build(
    LayerNode.group([
      CrossSpawnSpawner.node,
      FSUtil.node,
      Plugin.node,
      Truncate.node,
      Config.node,
      Agent.node,
      RuntimeFlags.node,
      Git.node,
      EffectFlock.node,
    ]),
  ),
  testInstanceStoreLayer,
)

const it = testEffect(shellLayer)

const ctx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const projectRoot = path.join(__dirname, "../..")
const quote = (text: string) => `"${text}"`
const squote = (text: string) => `'${text}'`
const bin = quote(process.execPath.replaceAll("\\", "/"))
const sh = () => Shell.name(Shell.acceptable())
const PS = (() => {
  const shell = Shell.acceptable()
  const name = Shell.name(shell)
  return name === "pwsh" || name === "powershell"
})()
const evalarg = (text: string) => (sh() === "cmd" ? quote(text) : squote(text))

const run = Effect.fn("ShellTokenEfficiencyTest.run")(function* (
  args: Tool.InferParameters<typeof ShellTool>,
  next: Tool.Context = ctx,
) {
  const info = yield* ShellTool
  const bash = yield* info.init()
  return yield* bash.execute(args, next)
})

const runIn = <A, E, R>(directory: string, self: Effect.Effect<A, E, R>) => self.pipe(provideInstance(directory))

const withEnv = <A, E, R>(set: Record<string, string | undefined>, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(set)) {
        prev[key] = process.env[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return prev
    }),
    () => self,
    (prev) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(prev)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
  )

const tokenEnvOff = {
  HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: undefined,
  OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY: undefined,
  HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: undefined,
  OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: undefined,
  HORDECODE_BASH_RAW: undefined,
  OPENCODE_BASH_RAW: undefined,
}
const withTokenEnv = <A, E, R>(set: Record<string, string | undefined>, self: Effect.Effect<A, E, R>) =>
  withEnv({ ...tokenEnvOff, ...set }, self)

const longLine = (repeat: number) => {
  const code = `console.log("x".repeat(Number(Bun.argv[1])))`
  const text = `${bin} -e ${evalarg(code)} ${repeat}`
  return PS ? `& ${text}` : text
}

const jsonLine = () => {
  const code = `console.log(JSON.stringify({content:"s".repeat(300),ok:true}))`
  const text = `${bin} -e ${evalarg(code)}`
  return PS ? `& ${text}` : text
}

const spillWithLongLine = (count: number) => {
  const code =
    `console.log(Array.from({length:Number(Bun.argv[1])},(_,i)=>i===0?"x".repeat(1200):"line-"+i).join(String.fromCharCode(10)))`
  const text = `${bin} -e ${evalarg(code)} ${count}`
  return PS ? `& ${text}` : text
}

describe("tool.shell token efficiency", () => {
  it.live("flag off leaves long-line output unchanged", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        {},
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("x".repeat(1200))
          expect(result.output).not.toContain("<elided")
        }),
      ),
    ),
  )

  it.live("flag on collapses a long line", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("x".repeat(160) + "\u2026<elided 1040 chars>")
          expect(result.output).not.toContain("x".repeat(1200))
        }),
      ),
    ),
  )

  it.live("OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY is the fallback name", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("<elided 1040 chars>")
          expect(result.output).not.toContain("x".repeat(1200))
        }),
      ),
    ),
  )

  it.live("HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY=0 vetoes OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY=1", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "0", OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("x".repeat(1200))
          expect(result.output).not.toContain("<elided")
        }),
      ),
    ),
  )

  it.live("HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC=0 vetoes the OPENCODE_ fallback", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        {
          HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1",
          HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "0",
          OPENCODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "1",
        },
        Effect.gen(function* () {
          const result = yield* run({ command: jsonLine() })
          expect(result.output).toContain("s".repeat(300))
          expect(result.output).not.toContain("<elided 300 chars>")
        }),
      ),
    ),
  )

  it.live("HORDECODE_BASH_RAW=0 vetoes OPENCODE_BASH_RAW=1", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        {
          HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1",
          HORDECODE_BASH_RAW: "0",
          OPENCODE_BASH_RAW: "1",
        },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("<elided 1040 chars>")
          expect(result.output).not.toContain("x".repeat(1200))
        }),
      ),
    ),
  )

  it.live("HORDECODE_BASH_RAW keeps raw output with the flag on", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1", HORDECODE_BASH_RAW: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("x".repeat(1200))
          expect(result.output).not.toContain("<elided")
        }),
      ),
    ),
  )

  it.live("OPENCODE_BASH_RAW is the fallback name with the flag on", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1", OPENCODE_BASH_RAW: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: longLine(1200) })
          expect(result.output).toContain("x".repeat(1200))
          expect(result.output).not.toContain("<elided")
        }),
      ),
    ),
  )

  it.live("spilled output is not cleaned", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: spillWithLongLine(Truncate.MAX_LINES + 100) })
          expect((result.metadata as { truncated?: boolean }).truncated).toBe(true)
          const filepath = (result.metadata as { outputPath?: string }).outputPath
          expect(filepath).toBeTruthy()
          expect(result.output).toContain("x".repeat(1200))
          expect(result.output).not.toContain("<elided")
          const saved = yield* (yield* FSUtil.Service).readFileString(filepath!)
          expect(saved).toContain("x".repeat(1200))
        }),
      ),
    ),
  )

  it.live("heuristic flag off keeps json untouched", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        { HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" },
        Effect.gen(function* () {
          const result = yield* run({ command: jsonLine() })
          expect(result.output).toContain("s".repeat(300))
          expect(result.output).not.toContain("<elided 300 chars>")
        }),
      ),
    ),
  )

  it.live("heuristic flag on applies the json shape", () =>
    runIn(
      projectRoot,
      withTokenEnv(
        {
          HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1",
          HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC: "1",
        },
        Effect.gen(function* () {
          const result = yield* run({ command: jsonLine() })
          expect(result.output).toContain("<elided 300 chars>")
          expect(result.output).not.toContain("s".repeat(300))
        }),
      ),
    ),
  )

  it.live("non-shrinking result is discarded (never-worse)", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const before = yield* withTokenEnv({}, run({ command: "echo plain" }))
        const after = yield* withTokenEnv({ HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY: "1" }, run({ command: "echo plain" }))
        expect(after.output).toBe(before.output)
      }),
    ),
  )
})
