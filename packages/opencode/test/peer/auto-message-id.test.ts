import { describe, expect, test } from "bun:test"
import { AUTO_ID_WINDOW_MS, autoMessageId } from "../../src/tool/peer"

describe("peer_send auto message id", () => {
  const now = 1_800_000_000_000
  test("same receiver, reply_to and text in one window give one id", () => {
    expect(autoMessageId("ses_a", "r1", "hello", now)).toBe(autoMessageId("ses_a", "r1", "hello", now + 1000))
  })
  test("different text, receiver or reply_to give different ids", () => {
    const base = autoMessageId("ses_a", "r1", "hello", now)
    expect(autoMessageId("ses_a", "r1", "hello!", now)).not.toBe(base)
    expect(autoMessageId("ses_b", "r1", "hello", now)).not.toBe(base)
    expect(autoMessageId("ses_a", undefined, "hello", now)).not.toBe(base)
  })
  test("the same text in a later window is a new message", () => {
    expect(autoMessageId("ses_a", undefined, "ok", now)).not.toBe(autoMessageId("ses_a", undefined, "ok", now + 2 * AUTO_ID_WINDOW_MS))
  })
  test("fits the 128 char message id limit", () => {
    expect(autoMessageId("ses_a", "r", "x".repeat(10_000), now).length).toBeLessThanOrEqual(128)
  })
})
