import { describe, expect, test } from "bun:test"
import fuzzysort from "fuzzysort"
import { slashDraftOnly, slashHasArgs, weakSlashMatch } from "../../src/component/prompt/autocomplete"

describe("slash autocomplete keeps typed arguments", () => {
  test("a bare partial command is cleared on hide", () => {
    expect(slashDraftOnly("/cont")).toBe(true)
    expect(slashDraftOnly("/contract")).toBe(true)
  })
  test("a command with arguments delivered in one burst is kept", () => {
    expect(slashDraftOnly("/contract Create a file ok.txt ;; test -f ok.txt")).toBe(false)
    expect(slashDraftOnly("/contract Create")).toBe(false)
    expect(slashDraftOnly("/contract ")).toBe(false)
  })
  test("non-slash text is never cleared", () => {
    expect(slashDraftOnly("hello")).toBe(false)
  })
  test("Enter on a command with arguments keeps them", () => {
    expect(slashHasArgs("/contract Create a file")).toBe(true)
    expect(slashHasArgs("/contract ")).toBe(false)
    expect(slashHasArgs("/cont")).toBe(false)
  })
})

describe("slash autocomplete never offers an unrelated command", () => {
  const score = (query: string, target: string) => fuzzysort.single(query, target)?.score ?? 0
  const weak = (query: string, name: string, description: string) =>
    weakSlashMatch(score(query, name), score(query, description), 0)
  test("scattered letters in a description are dropped", () => {
    expect(weak("undo", "/loops", "Scheduled jobs and loops")).toBe(true)
  })
  test("a word of the description and a short form of the name stay", () => {
    expect(weak("schedule", "/loops", "Scheduled jobs and loops")).toBe(false)
    expect(weak("mdl", "/models", "Switch model")).toBe(false)
  })
})
