import { describe, expect, test } from "bun:test"
import { estimateForkTokens, forkTaskPrompt, selectForkSlice, trimTrailingToolCall } from "../../src/tool/fork-context"

type Message = {
  info: {
    id: string
    role: "user" | "assistant"
    agentID?: string
    agent?: string
    providerID?: string
    modelID?: string
  }
}

function message(
  id: string,
  role: "user" | "assistant",
  agentID: string,
  extra: Partial<Message["info"]> = {},
): Message {
  return { info: { id, role, agentID, ...extra } }
}

describe("selectForkSlice", () => {
  test("selects the main slice when it has a user turn", () => {
    const messages = [
      message("m1", "user", "main"),
      message("m2", "assistant", "main", { agent: "build", providerID: "p", modelID: "m" }),
      message("a1", "user", "sub-1"),
    ]
    const slice = selectForkSlice(messages as never, "ses_target")
    expect(slice?.watermark).toBe("m2")
    expect(slice?.agentName).toBe("build")
    expect(slice?.model).toEqual({ providerID: "p", modelID: "m" })
    expect(slice?.mainMsgs.map((m) => m.info.id)).toEqual(["m1", "m2"])
  })

  test("falls back to the target agent slice when main has no user turn", () => {
    const messages = [
      message("s1", "user", "ses_target"),
      message("s2", "assistant", "ses_target", { agent: "general" }),
    ]
    const slice = selectForkSlice(messages as never, "ses_target")
    expect(slice?.mainMsgs.map((m) => m.info.id)).toEqual(["s1", "s2"])
    expect(slice?.agentName).toBe("general")
  })

  test("returns undefined for empty activity", () => {
    expect(selectForkSlice([], "ses_target")).toBeUndefined()
  })
})

describe("trimTrailingToolCall", () => {
  test("drops a trailing assistant tool call with no tool result", () => {
    const trimmed = trimTrailingToolCall([
      { role: "user", content: "do it" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: {} }],
      },
    ] as never)
    expect(trimmed.map((m) => m.role)).toEqual(["user"])
  })

  test("keeps a trailing assistant text message", () => {
    const trimmed = trimTrailingToolCall([
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ] as never)
    expect(trimmed.map((m) => m.role)).toEqual(["user", "assistant"])
  })

  test("drops the trailing tool batch of an in-progress tool call", () => {
    const trimmed = trimTrailingToolCall([
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: {} }] },
    ] as never)
    expect(trimmed.map((m) => m.role)).toEqual(["user"])
  })

  test("keeps a tool batch that is followed by a user message", () => {
    const trimmed = trimTrailingToolCall([
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: {} }] },
      { role: "user", content: "next" },
    ] as never)
    expect(trimmed.map((m) => m.role)).toEqual(["assistant", "tool", "user"])
  })
})

describe("estimateForkTokens", () => {
  test("is a positive conservative upper bound", () => {
    const tokens = estimateForkTokens({
      system: ["a".repeat(400)],
      tools: {},
      messages: [{ role: "user", content: "b".repeat(400) }] as never,
    })
    expect(tokens).toBeGreaterThanOrEqual(200)
    expect(tokens).toBeLessThan(400)
  })
})

describe("forkTaskPrompt", () => {
  test("frames the task as a forked subagent and keeps the task text last", () => {
    const text = forkTaskPrompt("What codeword was I told?")
    expect(text.startsWith("<system-reminder>")).toBe(true)
    expect(text).toContain("FORKED SUBAGENT")
    expect(text).toContain("do NOT start another")
    expect(text.endsWith("What codeword was I told?")).toBe(true)
  })
})
