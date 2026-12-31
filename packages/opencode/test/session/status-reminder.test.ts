import { describe, expect, test } from "bun:test"
import { StatusReminder } from "../../src/session/status-reminder"

const base = { peer: false, neverAsk: false, jobs: [] as string[], depth: 3, breadth: 8, embedding: false, experimental: [] as string[] }
const ask = { id: "x1", from: "Test 2", question: "what ran?", reply: "four tests", state: "completed" }

describe("status reminder", () => {
  test("first announcement lists every field and says peer is off", () => {
    const text = StatusReminder.render({ current: base, asks: [] })!
    expect(text).toContain("peer messaging (peer-db/1): OFF")
    expect(text).toContain("question auto-skip: OFF")
    expect(text).toContain("background jobs running: none")
    expect(text).toContain("nesting depth 3, at most 8 subagents")
    expect(text).toContain("semantic search (embeddings): OFF")
  })
  test("a breadth-only change resends the limits line", () => {
    const text = StatusReminder.render({ current: { ...base, breadth: 12 }, announced: { status: base, asks: [] }, asks: [] })!
    expect(text).toContain("at most 12 subagents")
  })
  test("nothing changed: no reminder", () => {
    expect(StatusReminder.render({ current: base, announced: { status: base, asks: [] }, asks: [] })).toBeUndefined()
  })
  test("only the changed field is sent", () => {
    const text = StatusReminder.render({ current: { ...base, peer: true }, announced: { status: base, asks: [] }, asks: [] })!
    expect(text).toContain("Session status changed:")
    expect(text).toContain("peer messaging (peer-db/1): ON")
    expect(text).not.toContain("auto-skip")
  })
  test("a side question about this session reaches the agent once", () => {
    const first = StatusReminder.render({ current: base, announced: { status: base, asks: [] }, asks: [ask] })!
    expect(first).toContain('session Test 2 asked a frozen copy of this session: "what ran?"')
    expect(first).toContain("four tests")
    expect(StatusReminder.render({ current: base, announced: { status: base, asks: ["x1"] }, asks: [ask] })).toBeUndefined()
  })
})

describe("status reminder records", () => {
  const base = { peer: false, neverAsk: false, jobs: [] as string[], depth: 3, breadth: 8, embedding: false, experimental: [] as string[] }
  test("a rule saved after the session started reaches the agent once", () => {
    const rec = { id: "rule/a.md", kind: "rule", text: "Test outputs go to tmp/test-out/." }
    const first = StatusReminder.render({ current: base, announced: { status: base, asks: [] }, asks: [], records: [rec] })!
    expect(first).toContain("project rule saved or changed after this session started")
    expect(first).toContain("tmp/test-out/")
    expect(StatusReminder.render({ current: base, announced: { status: base, asks: [], records: ["rule/a.md"] }, asks: [], records: [rec] })).toBeUndefined()
  })
})

test("an edited rule is announced again, the same text is not", () => {
  const id = (text: string) => StatusReminder.recordID("rule", "a.md", text)
  const pick = (text: string) =>
    StatusReminder.selectRecords([{ id: id(text), modified: 5 }], { since: 1, announced: [id("old text")] }).length
  expect(pick("old text")).toBe(0)
  expect(pick("new text")).toBe(1)
})

describe("status reminder spend cap", () => {
  test("shows the configured caps", () => {
    const s = { peer: false, neverAsk: false, jobs: [] as string[], depth: 2, breadth: 4, embedding: false, spend: { tree: 3 }, experimental: [] as string[] }
    expect(StatusReminder.render({ current: s, asks: [] })).toContain("spend cap: $3 per session tree, no daily cap")
  })
})

describe("status reminder behaviour keys", () => {
  const s = (b: Record<string, string>) => ({ peer: false, neverAsk: false, jobs: [] as string[], depth: 3, breadth: 8, embedding: false, experimental: [] as string[], behaviour: b })
  test("names changed keys only, never values", () => {
    const text = StatusReminder.render({ current: s({ permission: "b", model: "x" }), announced: { status: s({ permission: "a", model: "x" }), asks: [] }, asks: [] })!
    expect(text).toContain("config changed since the last status: permission")
    expect(text).not.toContain("model")
  })
  test("no change, no reminder", () => {
    expect(StatusReminder.render({ current: s({ permission: "a" }), announced: { status: s({ permission: "a" }), asks: [] }, asks: [] })).toBeUndefined()
  })
})

describe("status reminder self id", () => {
  test("a subagent sees its own id and its parent", () => {
    const current = { ...base, agent: "general", self: { id: "ses_child", parent: "ses_root" } }
    const out = StatusReminder.render({ current, asks: [] })!
    expect(out).toContain("Your session id: ses_child; you are a subagent of session ses_root")
  })
  test("a top-level session is named as such and a self change re-renders the agent line", () => {
    const first = { ...base, agent: "build", self: { id: "ses_a" } }
    expect(StatusReminder.render({ current: first, asks: [] })!).toContain("ses_a (top-level session)")
    const next = { ...first, self: { id: "ses_b" } }
    const diff = StatusReminder.render({ current: next, announced: { status: first, asks: [] }, asks: [] })!
    expect(diff).toContain("ses_b")
    expect(StatusReminder.render({ current: first, announced: { status: first, asks: [] }, asks: [] })).toBeUndefined()
  })
})

describe("status reminder record selection", () => {
  const found = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `${i % 2 ? "rule" : "decision"}/${String(i).padStart(2, "0")}.md`, modified: 100 + i }))

  test("every new record is delivered, five per turn, oldest first", () => {
    const all = found(12)
    const announced: string[] = []
    for (let turn = 0; turn < 3; turn++)
      announced.push(...StatusReminder.selectRecords(all, { since: 0, announced }).map((r) => r.id))
    expect(announced).toEqual(all.map((r) => r.id))
    expect(StatusReminder.selectRecords(all, { since: 0, announced })).toEqual([])
  })

  test("a record from before the session is not new", () => {
    expect(StatusReminder.selectRecords(found(3), { since: 101, announced: [] }).map((r) => r.modified)).toEqual([102])
  })
})

test("a server that is not connected is named once, and its return is reported", () => {
  const down = { ...base, mcpDown: ["github (failed)"] }
  expect(StatusReminder.render({ current: base, asks: [] })).not.toContain("MCP servers")
  expect(StatusReminder.render({ current: down, asks: [] })).toContain("MCP servers not connected (their tools are missing now")
  expect(StatusReminder.render({ current: down, announced: { status: down, asks: [] }, asks: [] })).toBeUndefined()
  expect(StatusReminder.render({ current: base, announced: { status: down, asks: [] }, asks: [] })).toContain("are back or were removed")
})
