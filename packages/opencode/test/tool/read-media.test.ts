// @ts-nocheck
import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Effect, Layer } from "effect"
import path from "path"
import { Agent } from "../../src/agent/agent"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Instruction } from "../../src/session/instruction"
import { LSP } from "../../src/lsp/lsp"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Truncate } from "@/tool/truncate"
import { Provider } from "@/provider/provider"
import { ProviderTest } from "../fake/provider"
import { SessionID, MessageID } from "../../src/session/schema"
import { ReadImageTool, ReadAudioTool, ReadVideoTool } from "../../src/tool/read-media"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const layer = AppNodeBuilder.build(
  LayerNode.group([Agent.node, FSUtil.node, CrossSpawnSpawner.node, Instruction.node, LSP.node, Ripgrep.node, Truncate.node]),
)
const it = testEffect(Layer.mergeAll(layer, ProviderTest.fake().layer, testInstanceStoreLayer))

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
const visionModel = () => {
  const base = ProviderTest.model()
  return ProviderTest.model({ capabilities: { ...base.capabilities, input: { ...base.capabilities.input, image: true } } })
}
const visionCtx = { ...ctx, extra: { model: visionModel() } }
const mediaModel = (kind: "audio" | "video") => {
  const base = ProviderTest.model()
  return ProviderTest.model({ capabilities: { ...base.capabilities, input: { ...base.capabilities.input, [kind]: true } } })
}
const mediaCtx = (kind: "audio" | "video") => ({ ...ctx, extra: { model: mediaModel(kind) } })

const put = (file: string, data: Uint8Array | string) => Effect.promise(() => Bun.write(file, data))

const run = (def: unknown, dir: string, args: { filePath: string }, next: typeof ctx) =>
  provideInstance(dir)(
    Effect.gen(function* () {
      const info = yield* def as never
      const tool = yield* info.init()
      return yield* tool.execute(args, next)
    }) as never,
  )

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74])
const mp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])

describe("media read tools", () => {
  it.live("read_image attaches a PNG when vision is available", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* put(path.join(dir, "a.png"), png)
      const result = yield* run(ReadImageTool, dir, { filePath: path.join(dir, "a.png") }, visionCtx)
      expect(result.attachments).toHaveLength(1)
      expect(result.attachments?.[0]?.mime).toBe("image/png")
    }),
  )

  it.live("read_audio attaches a WAV", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* put(path.join(dir, "a.wav"), wav)
      const result = yield* run(ReadAudioTool, dir, { filePath: path.join(dir, "a.wav") }, mediaCtx("audio"))
      expect(result.attachments).toHaveLength(1)
      expect(result.attachments?.[0]?.mime).toBe("audio/wav")
    }),
  )

  it.live("read_video attaches an MP4", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* put(path.join(dir, "a.mp4"), mp4)
      const result = yield* run(ReadVideoTool, dir, { filePath: path.join(dir, "a.mp4") }, mediaCtx("video"))
      expect(result.attachments).toHaveLength(1)
      expect(result.attachments?.[0]?.mime).toBe("video/mp4")
    }),
  )

  it.live("read_audio rejects a model without audio input", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* put(path.join(dir, "a.wav"), wav)
      const exit = yield* run(ReadAudioTool, dir, { filePath: path.join(dir, "a.wav") }, ctx).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
    }),
  )

  it.live("read_image rejects a non-image file", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* put(path.join(dir, "a.txt"), "hello")
      const exit = yield* run(ReadImageTool, dir, { filePath: path.join(dir, "a.txt") }, visionCtx).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
    }),
  )
})
