import { describe, expect, test } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID } from "../../src/session/schema"
import { wrapSteeredUserMessages } from "../../src/session/steer-wrap"

const info = (role: "user" | "assistant", id: string, created = 0) =>
  ({ id: MessageID.make(id), sessionID: "ses_wrap", role, time: { created } }) as unknown as SessionV1.Info

const textPart = (text: string, extra: Record<string, unknown> = {}) =>
  ({ type: "text", text, ...extra }) as unknown as SessionV1.Part

const withParts = (i: SessionV1.Info, parts: SessionV1.Part[]) => ({ info: i, parts }) as unknown as SessionV1.WithParts

describe("wrapSteeredUserMessages", () => {
  test("wraps user text that arrived after the last finished assistant", () => {
    const finished = info("assistant", "msg_a")
    const late = withParts(info("user", "msg_b"), [textPart("also fix the tests")])
    wrapSteeredUserMessages([late], finished)
    expect((late.parts[0] as unknown as { text: string }).text).toBe(
      [
        "<system-reminder>",
        "The user sent the following message:",
        "also fix the tests",
        "",
        "Please address this message and continue with your tasks.",
        "</system-reminder>",
      ].join("\n"),
    )
  })

  test("leaves user text at or before the last finished assistant alone", () => {
    const finished = info("assistant", "msg_b")
    const earlier = withParts(info("user", "msg_a"), [textPart("original")])
    wrapSteeredUserMessages([earlier], finished)
    expect((earlier.parts[0] as unknown as { text: string }).text).toBe("original")
  })

  test("skips ignored, synthetic, and blank text parts", () => {
    const finished = info("assistant", "msg_a")
    const late = withParts(info("user", "msg_b"), [
      textPart("ignored", { ignored: true }),
      textPart("synthetic", { synthetic: true }),
      textPart("   "),
    ])
    wrapSteeredUserMessages([late], finished)
    expect((late.parts[0] as unknown as { text: string }).text).toBe("ignored")
    expect((late.parts[1] as unknown as { text: string }).text).toBe("synthetic")
    expect((late.parts[2] as unknown as { text: string }).text).toBe("   ")
  })

  test("does nothing when no assistant has finished yet", () => {
    const late = withParts(info("user", "msg_a"), [textPart("first")])
    wrapSteeredUserMessages([late], undefined)
    expect((late.parts[0] as unknown as { text: string }).text).toBe("first")
  })
})
