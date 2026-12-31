import { describe, expect, test } from "bun:test"
import { hasOpenExchange, peerNoteView, peerReply, peerToolView, peerUserView, peerPreview } from "../../src/routes/session/peer-view"

describe("messages between sessions in the transcript", () => {
  test("the sender sees target, sent text, reply and cost", () => {
    const view = peerToolView({
      tool: "session",
      metadata: { peer: { action: "ask", to: "ses_b", toName: "Docs", text: "what changed?", cost: 0.01 } },
      output: "two files",
    })
    expect(view).toMatchObject({
      title: "# session ask -> Docs (ses_b)",
      sent: "what changed?",
      replyLabel: "reply",
      reply: "two files",
      cost: 0.01,
    })
  })

  test("session actions without a message keep the generic row", () => {
    expect(peerToolView({ tool: "session", metadata: {}, output: "No child sessions." })).toBeUndefined()
    expect(peerToolView({ tool: "bash", metadata: { peer: {} } })).toBeUndefined()
  })

  test("an inbound peer part is a labelled block, other synthetic parts stay hidden", () => {
    expect(
      peerUserView([
        { type: "text", synthetic: true, metadata: { peer: "peer-db/1", peer_from: "ses_a", peer_from_name: "A", peer_text: "hi" } },
        { type: "text", synthetic: true },
      ]),
    ).toEqual([{ title: "Message from session A (ses_a)", from: "A", body: "hi" }])
  })

  test("a note on an answer shows question, tools and reply, and marks an open exchange", () => {
    const metadata = { exchange: { from: "ses_a", fromName: "A", question: "q", state: "answering", tools: ["read"] } }
    expect(peerNoteView(metadata)).toMatchObject({ title: "Message from session A (ses_a)", question: "q", tools: ["read"] })
    expect(hasOpenExchange([{ metadata }])).toBe(true)
    expect(hasOpenExchange([{ metadata: { exchange: { state: "completed" } } }, {}])).toBe(false)
  })

  test("a sent card shows only the reply that quotes it and comes from its target", () => {
    const reply = (from: string, replyTo: string, body: string) => ({
      type: "text",
      synthetic: true,
      metadata: { peer: "peer-db/1", peer_from: from, peer_reply_to: replyTo, peer_text: body },
    })
    const parts = [reply("ses_b", "m1", "done"), reply("ses_x", "m1", "spoofed"), reply("ses_b", "m0", "older")]
    expect(peerReply(parts, "ses_b", "m1")).toBe("done")
    expect(peerReply(parts, "ses_b", "")).toBe("")
  })

  test("a send turn another process runs counts as open until it settles", () => {
    expect(hasOpenExchange([{ metadata: { peer_state: "delivered" } }])).toBe(true)
    expect(hasOpenExchange([{ metadata: { peer_state: "completed" } }])).toBe(false)
  })

  test("an inbound peer message folds to one line when long or multi-line", () => {
    expect(peerPreview("short note")).toEqual({ line: "short note", more: false })
    expect(peerPreview("line one\nline two")).toEqual({ line: "line one line two...", more: true })
    const long = peerPreview("x ".repeat(80))
    expect(long.more).toBe(true)
    expect(long.line.length).toBeLessThanOrEqual(103)
  })

  test("a session-less CLI sender is named by its directory", () => {
    const [view] = peerUserView([
      { type: "text", synthetic: true, metadata: { peer: "peer-db/1", peer_from: "ins_x", peer_sender_directory: "/a/b/rc43", peer_text: "t" } },
    ])
    expect(view.from).toBe("rc43 (cli)")
  })
})

describe("peerWaiting", () => {
  const { peerWaiting, WAIT_WINDOW_MS } = require("../../src/routes/session/peer-view")
  const send = (to: string, extra: Record<string, unknown> = {}) => ({
    type: "tool",
    tool: "peer_send",
    state: { metadata: { peer: { to, toName: "B", messageId: "m1", ...extra } } },
  })
  const inbound = (from: string) => ({ type: "text", synthetic: true, metadata: { peer: "peer-db/1", peer_from: from } })
  test("a send with no later message from the target waits", () =>
    expect(peerWaiting([{ time: 0, parts: [send("ses_b")] }], 60_000)).toEqual([{ to: "ses_b", name: "B", since: 0 }]))
  test("a later message from the target clears it", () =>
    expect(peerWaiting([{ time: 0, parts: [send("ses_b")] }, { time: 1, parts: [inbound("ses_b")] }], 60_000)).toEqual([]))
  test("a reply, a refused send and an old send do not wait", () => {
    expect(peerWaiting([{ time: 0, parts: [send("ses_b", { replyTo: "x" })] }], 1)).toEqual([])
    expect(peerWaiting([{ time: 0, parts: [{ ...send("ses_b"), state: { metadata: { reason: "unknown-instance", peer: { to: "ses_b" } } } }] }], 1)).toEqual([])
    expect(peerWaiting([{ time: 0, parts: [send("ses_b")] }], WAIT_WINDOW_MS + 1)).toEqual([])
  })
})

describe("peerAnswered", () => {
  const { peerAnswered, ANSWERED_SHOW_MS } = require("../../src/routes/session/peer-view")
  const send = { type: "tool", tool: "peer_send", state: { metadata: { peer: { to: "ses_b", toName: "B", messageId: "m1" } } } }
  const inbound = { type: "text", synthetic: true, metadata: { peer: "peer-db/1", peer_from: "ses_b" } }
  test("an answer to a waiting send is shown with its message id", () =>
    expect(peerAnswered([{ id: "u1", time: 0, parts: [send] }, { id: "u2", time: 10, parts: [inbound] }], 1000)).toEqual([
      { from: "ses_b", name: "B", at: 10, messageID: "u2" },
    ]))
  test("an unsolicited message is not an answer", () =>
    expect(peerAnswered([{ id: "u2", time: 10, parts: [inbound] }], 1000)).toEqual([]))
  test("the notice expires", () =>
    expect(peerAnswered([{ id: "u1", time: 0, parts: [send] }, { id: "u2", time: 10, parts: [inbound] }], ANSWERED_SHOW_MS + 11)).toEqual([]))
})
