import { describe, expect, test } from "bun:test"
import { queuedContent, queuedMessages, queuedText, takeQueued } from "../src/component/prompt/queued"

const msgs = [
  { id: "u1", role: "user" },
  { id: "a1", role: "assistant" },
  { id: "u2", role: "user" },
  { id: "u3", role: "user" },
]
const parts: Record<string, any[]> = {
  u2: [
    { type: "text", text: " first " },
    { type: "text", text: "note", synthetic: true },
  ],
  u3: [{ type: "text", text: "second" }],
}

describe("queued prompts", () => {
  test("only user messages after the last assistant are queued", () => {
    expect(queuedMessages(msgs).map((m) => m.id)).toEqual(["u2", "u3"])
    expect(queuedMessages(msgs.slice(0, 2))).toEqual([])
  })
  test("text keeps order and drops synthetic parts", () => {
    expect(queuedText(queuedMessages(msgs), (id) => parts[id] ?? [])).toBe("first\n\nsecond")
  })
  test("takeQueued aborts, waits for idle, deletes in order", async () => {
    const calls: string[] = []
    let idle = false
    const out = await takeQueued({
      client: {
        session: {
          abort: async () => {
            calls.push("abort")
            setTimeout(() => (idle = true), 20)
          },
          deleteMessage: async ({ messageID }) => {
            if (!idle) throw new Error("busy")
            calls.push(`delete ${messageID}`)
          },
        },
      },
      sessionID: "s",
      messages: () => msgs,
      parts: (id) => parts[id] ?? [],
      idle: () => idle,
    })
    expect(calls).toEqual(["abort", "delete u2", "delete u3"])
    expect(out?.text).toBe("first\n\nsecond")
  })
  test("nothing queued: no abort", async () => {
    let aborted = false
    const out = await takeQueued({
      client: { session: { abort: async () => void (aborted = true), deleteMessage: async () => {} } },
      sessionID: "s",
      messages: () => msgs.slice(0, 2),
      parts: () => [],
      idle: () => true,
    })
    expect(out).toBeUndefined()
    expect(aborted).toBe(false)
  })

  const image = (value: string, url: string) => ({
    id: `p-${url}`,
    messageID: "m",
    sessionID: "s",
    type: "file",
    mime: "image/png",
    url,
    source: { type: "file", path: "x", text: { start: 0, end: value.length, value } },
  })
  const withImages: Record<string, any[]> = {
    u2: [{ type: "text", text: " look at [Image 1] now" }, image("[Image 1]", "data:one")],
    u3: [{ type: "text", text: "and [Image 1]" }, image("[Image 1]", "data:two")],
  }
  const take = (over: {
    del?: (id: string) => Promise<unknown>
    parts?: Record<string, any[]>
    idle?: () => boolean
  }) =>
    takeQueued({
      client: {
        session: {
          abort: async () => {},
          deleteMessage: ({ messageID }) => (over.del ?? (async () => ({})))(messageID),
        },
      },
      sessionID: "s",
      messages: () => msgs,
      parts: (id) => (over.parts ?? parts)[id] ?? [],
      idle: over.idle ?? (() => true),
      timeoutMs: 60,
    })

  test("attachments come back with the text, each at its own place", async () => {
    const out = await take({ parts: withImages })
    expect(out?.text).toBe("look at [Image 1] now\n\nand [Image 1]")
    expect(out?.parts.map((p: any) => p.url)).toEqual(["data:one", "data:two"])
    for (const p of out!.parts as any[]) {
      expect(p.id).toBeUndefined()
      expect(p.messageID).toBeUndefined()
      expect(out!.text.slice(p.source.text.start, p.source.text.end)).toBe("[Image 1]")
    }
    expect((out!.parts as any[])[1].source.text.start).toBe(27)
    expect(queuedContent([], () => []).text).toBe("")
  })

  test("a message the server did not delete is not taken, so it is not sent twice", async () => {
    const refused = await take({ del: async (id) => (id === "u3" ? { error: { name: "Busy" } } : {}) })
    expect(refused?.text).toBe("first")
    const thrown = await take({ del: async () => Promise.reject(new Error("busy")) })
    expect(thrown).toEqual({ text: "", parts: [], messages: [], left: 2 })
  })

  test("a turn that does not stop in time leaves the queue alone", async () => {
    const deleted: string[] = []
    const out = await take({ idle: () => false, del: async (id) => deleted.push(id) })
    expect(deleted).toEqual([])
    expect(out).toEqual({ text: "", parts: [], messages: [], left: 2 })
  })

  test("a queued message without user content (a subagent result) stays in the session", async () => {
    const deleted: string[] = []
    const out = await take({
      parts: {
        u2: [{ type: "text", text: "subagent finished", synthetic: true }],
        u3: [{ type: "text", text: "second" }],
      },
      del: async (id) => deleted.push(id),
    })
    expect(deleted).toEqual(["u3"])
    expect(out?.text).toBe("second")
    expect(out?.left).toBe(0)
  })
})
