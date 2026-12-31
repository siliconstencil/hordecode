import { expect, test } from "bun:test"
import { SessionCompaction } from "@opencode-ai/core/session/compaction"
import { SessionMessage } from "@opencode-ai/core/session/message"

const userMessage = (text: string) =>
  ({
    type: "user",
    id: `msg_${text.length}`,
    text,
    files: [],
    agents: [],
    time: { created: 0 },
  }) as unknown as SessionMessage.Message

const assistantMessage = (tokens?: {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}) =>
  ({
    type: "assistant",
    id: `msg_a${tokens?.input ?? "none"}`,
    agent: "build",
    model: { providerID: "test", modelID: "test" },
    content: [],
    finish: "stop",
    time: { created: 0 },
    ...(tokens ? { tokens } : {}),
  }) as unknown as SessionMessage.Message

test("compaction prompt preserves detailed work state and relevant files", () => {
  const prompt = SessionCompaction.buildPrompt({ context: ["conversation history"] })

  expect(prompt).toStartWith(
    "Here is the conversation so far:\n\n<conversation>\nconversation history\n</conversation>",
  )
  expect(prompt.indexOf("</conversation>")).toBeLessThan(prompt.indexOf("Create a new anchored summary"))
  expect(prompt).toContain("conversation history in the <conversation> tags above")
  expect(prompt).toContain("## Work State\n### Completed")
  expect(prompt).toContain("### Active")
  expect(prompt).toContain("### Blocked")
  expect(prompt).toContain("## Relevant Files")
})

test("compaction prompt gives update instructions for a prior summary", () => {
  const prompt = SessionCompaction.buildPrompt({
    context: ["new conversation"],
    previousSummary: "existing summary",
  })

  expect(prompt.indexOf("<conversation>")).toBeLessThan(prompt.indexOf("<prior-summary>"))
  expect(prompt.indexOf("</prior-summary>")).toBeLessThan(prompt.indexOf("The <prior-summary> summarizes"))
  expect(prompt).toContain(
    "Carry forward objectives, constraints, user directives, decisions, and parallel workstreams from the <prior-summary>",
  )
  expect(prompt).toContain('Move completed work from "Active" to "Completed".')
  expect(prompt).toContain('Update "Objective" and "Next Move" to reflect the current work state.')
})

test("compaction describes tool media without embedding base64", () => {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
  const serialized = SessionCompaction.serializeToolContent([
    { type: "text", text: "Image read successfully" },
    {
      type: "file",
      uri: `data:image/png;base64,${base64}`,
      mime: "image/png",
      name: "pixel.png",
    },
  ])

  expect(serialized).toBe("Image read successfully\n[Attached image/png: pixel.png]")
  expect(serialized).not.toContain(base64)
})

// Recorded provider usage sample: a turn that sent 90k input, 1k cache read,
// 2k cache write, and produced 5k output. The char-based estimate of the same
// request is far lower, so compaction must trigger from the measured numbers.
test("trigger token count uses provider usage instead of the request estimate", () => {
  const request = {
    system: [],
    messages: [],
    tools: [],
  }
  const estimateBefore = SessionCompaction.triggerTokenCount({
    entries: [{ seq: 1, message: userMessage("hello") }, { seq: 2, message: assistantMessage() }],
    request,
  })
  const measured = SessionCompaction.triggerTokenCount({
    entries: [
      { seq: 1, message: userMessage("hello") },
      {
        seq: 2,
        message: assistantMessage({
          input: 90_000,
          output: 5_000,
          reasoning: 0,
          cache: { read: 1_000, write: 2_000 },
        }),
      },
    ],
    request,
  })

  expect(measured).toBe(98_000)
  expect(estimateBefore).toBeLessThan(measured)
})

test("trigger token count ignores an inflated estimate when usage exists", () => {
  const huge = "x".repeat(400_000)
  const request = {
    system: [],
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: huge }] }],
    tools: [],
  }
  const estimated = SessionCompaction.triggerTokenCount({
    entries: [{ seq: 1, message: userMessage(huge) }],
    request,
  })
  const measured = SessionCompaction.triggerTokenCount({
    entries: [
      { seq: 1, message: userMessage(huge) },
      {
        seq: 2,
        message: assistantMessage({
          input: 1_000,
          output: 200,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        }),
      },
    ],
    request,
  })

  expect(measured).toBe(1_200)
  expect(measured).toBeLessThan(estimated)
})

test("trigger token count adds an estimate for parts added after the last measured turn", () => {
  const usage = { input: 50_000, output: 1_000, reasoning: 0, cache: { read: 0, write: 0 } }
  const request = { system: [], messages: [], tools: [] }
  const short = SessionCompaction.triggerTokenCount({
    entries: [
      { seq: 1, message: assistantMessage(usage) },
      { seq: 2, message: userMessage("hi") },
    ],
    request,
  })
  const long = SessionCompaction.triggerTokenCount({
    entries: [
      { seq: 1, message: assistantMessage(usage) },
      { seq: 2, message: userMessage("follow up ".repeat(1_000)) },
    ],
    request,
  })

  expect(short).toBeGreaterThan(51_000)
  expect(long).toBeGreaterThan(short)
})

test("trigger token count falls back to the estimate when the last turn reported no usage", () => {
  const request = {
    system: [],
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "x".repeat(40_000) }] }],
    tools: [],
  }
  const empty = SessionCompaction.triggerTokenCount({
    entries: [{ seq: 1, message: userMessage("hello") }],
    request,
  })
  const zeroed = SessionCompaction.triggerTokenCount({
    entries: [
      { seq: 1, message: userMessage("hello") },
      {
        seq: 2,
        message: assistantMessage({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }),
      },
    ],
    request,
  })

  expect(zeroed).toBe(empty)
  expect(zeroed).toBeGreaterThan(10_000)
})
