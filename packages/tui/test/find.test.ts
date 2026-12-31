import { describe, expect, test } from "bun:test"
import { findMatches, findParts, findPattern, findRanges, splitFindText } from "../src/routes/session/find"
import type { Part } from "@opencode-ai/sdk/v2"

const user = (id: string, text: string, synthetic = false): Part[] => [
  { id: `${id}-text`, sessionID: "s", messageID: id, type: "text", text, synthetic } as Part,
]
const assistant = (id: string, text: string, extra: Partial<Extract<Part, { type: "text" }>> = {}): Part[] => [
  { id: `${id}-text`, sessionID: "s", messageID: id, type: "text", text, ...extra } as Part,
]

describe("session find", () => {
  test("collects searchable transcript text in order and skips non-text content", () => {
    const messages = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "c1", role: "compaction" },
    ]
    const parts = new Map<string, Part[]>([
      ["u1", user("u1", "  Hello Prompt  ")],
      [
        "a1",
        [
          { id: "r1", sessionID: "s", messageID: "a1", type: "reasoning", text: "hidden", time: { start: 0 } } as Part,
          { id: "t1", sessionID: "s", messageID: "a1", type: "tool", tool: "bash", callID: "c", state: { status: "completed", input: {}, output: "tool output", title: "", metadata: {}, time: { start: 0, end: 1 } } } as Part,
          { id: "a1-text", sessionID: "s", messageID: "a1", type: "text", text: "  Assistant answer  " } as Part,
        ],
      ],
      ["c1", []],
    ])
    const meta = new Map([
      ["c1", { summary: "  Compaction summary  ", status: "done" }],
    ])

    const result = findParts(messages, (id) => parts.get(id) ?? [], (id) => meta.get(id))

    expect(result).toEqual([
      { messageID: "u1", partID: "message", text: "Hello Prompt" },
      { messageID: "a1", partID: "a1-text", text: "Assistant answer" },
      { messageID: "c1", partID: "message", text: "Compaction summary" },
    ])
  })

  test("skips synthetic, ignored, reasoning/tool-like metadata text and failed aborted compaction", () => {
    const messages = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "c1", role: "compaction" },
    ]
    const parts = new Map<string, Part[]>([
      ["u1", [...user("u1", "real"), ...user("u1s", "synthetic", true)]],
      [
        "a1",
        [
          ...assistant("a1", "show me"),
          ...assistant("a1i", "ignored", { ignored: true }),
          ...assistant("a1r", "recap", { metadata: { recap: true } as any }),
          ...assistant("a1a", "advisor", { metadata: { advisor: "x" } as any }),
        ],
      ],
      ["c1", []],
    ])
    const meta = new Map([["c1", { status: "failed", error: { type: "aborted", message: "nope" } }]])

    expect(findParts(messages, (id) => parts.get(id) ?? [], (id) => meta.get(id))).toEqual([
      { messageID: "u1", partID: "message", text: "real" },
      { messageID: "a1", partID: "a1-text", text: "show me" },
    ])
  })

  test("matches case-insensitively with multiple occurrences and stable indices", () => {
    const pattern = findPattern("  TeSt  ")
    expect(pattern?.source).toBe("test")
    const parts = [
      { messageID: "u1", partID: "message", text: "Test one test two" },
      { messageID: "a1", partID: "p1", text: "nope" },
      { messageID: "a2", partID: "p2", text: "TEST" },
    ]

    expect(findMatches(parts, pattern)).toEqual([
      { messageID: "u1", partID: "message", occurrence: 0 },
      { messageID: "u1", partID: "message", occurrence: 1 },
      { messageID: "a2", partID: "p2", occurrence: 0 },
    ])
  })

  test("splits text for highlight rendering", () => {
    const pattern = findPattern("foo")
    expect(splitFindText("foo bar FOO", pattern, 1)).toEqual([
      { text: "foo", match: true, current: false },
      { text: " bar ", match: false, current: false },
      { text: "FOO", match: true, current: true },
    ])
  })

  test("empty or whitespace query produces no pattern", () => {
    expect(findPattern("")).toBeUndefined()
    expect(findPattern("   ")).toBeUndefined()
    expect(findMatches([{ messageID: "m", partID: "p", text: "abc" }], undefined)).toEqual([])
  })
})

describe("matchRow", () => {
  const { matchRow } = require("../src/routes/session/find")
  test("first line is row 0", () => expect(matchRow("hello ADR", 6, 80)).toBe(0))
  test("counts earlier lines and wraps", () => expect(matchRow("a\n" + "x".repeat(200) + "\nADR", 205, 80)).toBe(4))
  test("wrapped position on the same line", () => expect(matchRow("y".repeat(170) + "ADR", 170, 80)).toBe(2))
})

test("find pairs the Turkish dotted and dotless i", () => {
  const text = "\u0130stanbul Istanbul istanbul \u0131stanbul"
  for (const query of ["istanbul", "\u0130STANBUL", "Istanbul", "\u0131stanbul"])
    expect(findRanges(text, findPattern(query)).map((r) => r.start)).toEqual([0, 9, 18, 27])
  expect(findRanges("a.b axb", findPattern("a.b"))).toEqual([{ start: 0, end: 3 }])
})
