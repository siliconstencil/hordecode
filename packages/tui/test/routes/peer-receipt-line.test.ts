import { describe, expect, test } from "bun:test"
import { receiptLine } from "../../src/routes/session/peer-view"

describe("peer receipt line", () => {
  test("summarizes a JSON receipt", () => {
    expect(receiptLine(JSON.stringify({ state: "delivered", messageId: "m1", duplicate: false }))).toBe("delivered - message m1")
  })
  test("keeps plain text", () => {
    expect(receiptLine("Refused: self-session")).toBe("Refused: self-session")
  })
})
