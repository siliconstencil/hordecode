import { describe, expect, test } from "bun:test"
import { fromRow, toRow } from "../../src/session/session"
import type { MessageID, SessionID } from "../../src/session/schema"

// Fork provenance must survive the DB round-trip so a resumed fork child still
// reports the session and message its context was captured from.
describe("session fork provenance", () => {
  test("toRow and fromRow preserve contextFrom and contextWatermark", () => {
    const info = {
      id: "ses_child" as SessionID,
      slug: "child",
      projectID: "proj",
      directory: "/tmp/work",
      title: "child",
      version: "0.1.8",
      time: { created: 1, updated: 2 },
      contextFrom: "ses_parent" as SessionID,
      contextWatermark: "msg_watermark" as MessageID,
    }
    const row = toRow(info as never)
    expect(row.context_from as string).toBe("ses_parent")
    expect(row.context_watermark as string).toBe("msg_watermark")
    const back = fromRow(row as never)
    expect(back.contextFrom as string).toBe("ses_parent")
    expect(back.contextWatermark as string).toBe("msg_watermark")
  })
})
