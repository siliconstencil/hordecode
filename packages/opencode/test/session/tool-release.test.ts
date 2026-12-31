import { expect, test } from "bun:test"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { streamText, tool, wrapLanguageModel } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import z from "zod"
import { holdToolCalls } from "../../src/session/llm/tool-release"

type Finish = Extract<LanguageModelV3StreamPart, { type: "finish" }>["finishReason"]["unified"]

const call = (id: string, providerExecuted?: boolean): LanguageModelV3StreamPart => ({
  type: "tool-call",
  toolCallId: id,
  toolName: "run",
  input: "{}",
  providerExecuted,
})
const finish = (unified: Finish): LanguageModelV3StreamPart => ({
  type: "finish",
  finishReason: { unified, raw: unified },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
})
const text: LanguageModelV3StreamPart = { type: "text-start", id: "t" }

const source = (parts: LanguageModelV3StreamPart[]) =>
  new ReadableStream<LanguageModelV3StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })

async function released(parts: LanguageModelV3StreamPart[], options?: { requireFinishReason?: boolean }) {
  const out: string[] = []
  for (const part of await Array.fromAsync(holdToolCalls(source(parts), options) as unknown as AsyncIterable<LanguageModelV3StreamPart>)) out.push(part.type === "tool-call" ? part.toolCallId : part.type)
  return out
}

test("an earlier call runs once the next block starts; the last one is dropped on an unsafe finish", async () => {
  for (const reason of ["length", "content-filter", "error"] as const)
    expect(await released([call("a"), text, call("b"), finish(reason)])).toEqual(["a", "text-start", "finish"])
})

test("held calls are released before a safe finish", async () => {
  for (const reason of ["tool-calls", "stop"] as const)
    expect(await released([call("a"), call("b"), finish(reason)])).toEqual(["a", "b", "finish"])
})

// opencode 2.x finalizes calls only on stop or tool-calls; a missing or unknown reason is a broken stream.
test("a missing or unknown finish reason runs nothing and fails the stream", async () => {
  expect(await released([call("a"), finish("other")])).toEqual(["error", "finish"])
  const bare = finish("other") as Extract<LanguageModelV3StreamPart, { type: "finish" }>
  bare.finishReason = { unified: "other", raw: undefined }
  expect(await released([call("a"), bare])).toEqual(["error", "finish"])
  expect(await released([call("a"), bare], { requireFinishReason: false })).toEqual(["a", "finish"])
  bare.finishReason = { unified: "other", raw: "end" }
  expect(await released([call("a"), bare])).toEqual(["a", "finish"])
})

// A retry would run the released call a second time, so a later broken finish only drops the held one.
test("a broken finish after a released call raises no error", async () => {
  const next: LanguageModelV3StreamPart = { type: "tool-input-start", id: "b", toolName: "write" }
  expect(await released([call("a"), next, call("b"), finish("other")])).toEqual(["a", "tool-input-start", "finish"])
})

test("a stream that ends without a finish releases nothing", async () => {
  expect(await released([call("a")])).toEqual([])
})

test("a provider-executed call passes through", async () => {
  expect(await released([call("a", true), finish("length")])).toEqual(["a", "finish"])
})

// vercel/ai ce6307f: a duplicate finish event must not run a queued tool twice.
test("duplicate finish events run a tool once through streamText", async () => {
  let runs = 0
  const model = new MockLanguageModelV3({
    doStream: async () => ({ stream: source([call("a"), finish("tool-calls"), finish("tool-calls")]) }),
  })
  const result = streamText({
    model: wrapLanguageModel({
      model,
      middleware: {
        specificationVersion: "v3",
        async wrapStream({ doStream }) {
          const inner = await doStream()
          return { ...inner, stream: holdToolCalls(inner.stream) }
        },
      },
    }),
    prompt: "go",
    tools: { run: tool({ inputSchema: z.object({}), execute: async () => String(++runs) }) },
  })
  for await (const _ of result.fullStream) {
  }
  expect(runs).toBe(1)
})
