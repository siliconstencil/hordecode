import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import path from "path"
import {
  isDuplicateEntry,
  MAX_HISTORY_ENTRIES,
  mergeSessionHistory,
  parsePromptHistory,
  sessionPromptHistory,
  type PromptInfo,
} from "../../src/prompt/history"

const entry = (input: string, parts: PromptInfo["parts"] = []): PromptInfo => ({ input, parts })

const message = (
  role: string,
  parts: { type: string; text?: string; synthetic?: boolean; ignored?: boolean }[],
) => ({ role, parts })

describe("prompt history", () => {
  test("recovers valid JSONL entries around corruption", () => {
    expect(parsePromptHistory(`${JSON.stringify(entry("one"))}\nnot-json\n${JSON.stringify(entry("two"))}\n`)).toEqual([
      entry("one"),
      entry("two"),
    ])
  })

  test("retains only the newest entries", () => {
    const input = Array.from({ length: MAX_HISTORY_ENTRIES + 5 }, (_, index) =>
      JSON.stringify(entry(String(index))),
    ).join("\n")
    const result = parsePromptHistory(input)
    expect(result).toHaveLength(MAX_HISTORY_ENTRIES)
    expect(result[0]?.input).toBe("5")
  })

  test("dedupes only identical consecutive entries", () => {
    expect(isDuplicateEntry(undefined, entry("hello"))).toBe(false)
    expect(isDuplicateEntry(entry("hello"), entry("hello"))).toBe(true)
    expect(isDuplicateEntry(entry("foo"), entry("bar"))).toBe(false)
    expect(isDuplicateEntry({ ...entry("ls"), mode: "normal" }, { ...entry("ls"), mode: "shell" })).toBe(false)
  })

  test("does not dedupe entries with different parts", () => {
    const a = entry("describe this", [
      { type: "file", mime: "image/png", filename: "a.png", url: "data:image/png;base64,AAA" },
    ])
    const b = entry("describe this", [
      { type: "file", mime: "image/png", filename: "b.png", url: "data:image/png;base64,BBB" },
    ])
    expect(isDuplicateEntry(a, b)).toBe(false)
  })

  test("derives session history from visible user text parts", () => {
    const result = sessionPromptHistory([
      message("user", [
        { type: "text", text: "first prompt" },
        { type: "file" },
      ]),
      message("assistant", [{ type: "text", text: "assistant reply" }]),
      message("user", [
        { type: "text", text: "ignored notice", synthetic: true },
        { type: "text", text: "hidden", ignored: true },
      ]),
      message("user", [
        { type: "text", text: "second" },
        { type: "text", text: "prompt" },
      ]),
    ])
    expect(result).toEqual([entry("first prompt"), entry("second\nprompt")])
  })

  test("walks session prompts first and then continues into global history", () => {
    const global = [entry("global one"), entry("global two"), entry("session one")]
    const session = [entry("session one"), entry("session two")]
    expect(mergeSessionHistory(session, global)).toEqual([
      entry("global one"),
      entry("global two"),
      entry("session one"),
      entry("session two"),
    ])
    expect(mergeSessionHistory([entry("repeat")], [{ ...entry("repeat"), mode: "normal" }])).toEqual([
      entry("repeat"),
    ])
  })

  test("a new session keeps global history unchanged", () => {
    const global = [entry("one"), entry("two")]
    expect(mergeSessionHistory([], global)).toEqual(global)
  })

  test("prompt history bindings pass the current session entries", () => {
    const source = readFileSync(path.join(import.meta.dir, "../../src/component/prompt/index.tsx"), "utf8")
    expect(source).toContain("sessionPromptHistory(")
    expect(source).toContain("selectMessages(sync.data.message[props.sessionID]")
    expect(source).toContain("history.move(-1, input.plainText, sessionHistory())")
    expect(source).toContain("history.move(1, input.plainText, sessionHistory())")
  })
})
