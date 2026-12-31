import { afterEach, expect, test } from "bun:test"
import { resetPromptStash, stashedDraft } from "../../src/component/prompt"
import { createDraftTyper } from "../../src/component/prompt/dialog-draft"

const keys = new Set(["h", "l", "j", "k", "1"])
// Mirrors the TUI: a prompt binding takes a reserved key and asks claim(); other keys reach key().
const press = (typer: ReturnType<typeof createDraftTyper>, text: string, moves: string[] = []) => {
  for (const ch of text) {
    if (keys.has(ch)) {
      if (!typer.claim(ch)) moves.push(ch)
    } else typer.key({ name: ch === " " ? "space" : ch, sequence: ch })
  }
}

afterEach(() => resetPromptStash())

test("words that start with or contain prompt keys reach the draft whole", () => {
  const typer = createDraftTyper(() => keys)
  const moves: string[] = []
  press(typer, "hello all jk 1", moves)
  expect(stashedDraft()).toBe("hello all jk 1")
  // Only the leading "h" ran its prompt binding; once writing, prompt keys are text.
  expect(moves).toEqual(["h"])
})

test("plain prompt-key navigation leaves no text", () => {
  const typer = createDraftTyper(() => keys)
  const moves: string[] = []
  press(typer, "hlhl", moves)
  typer.key({ name: "return" })
  expect(moves).toEqual(["h", "l", "h", "l"])
  expect(stashedDraft()).toBeUndefined()
})

test("backspace trims held keys first, then typed text; ctrl keys are ignored", () => {
  const typer = createDraftTyper(() => keys)
  press(typer, "abc")
  typer.key({ name: "c", sequence: "c", ctrl: true })
  typer.key({ name: "backspace" })
  expect(stashedDraft()).toBe("ab")
})

test("Enter that ends typed-ahead text is claimed once and does not answer", () => {
  const typer = createDraftTyper(() => keys)
  press(typer, "go on")
  typer.key({ name: "return" })
  expect(typer.claimReturn()).toBe(true)
  expect(stashedDraft()).toBe("go on")
  // The next Enter answers the prompt.
  typer.key({ name: "return" })
  expect(typer.claimReturn()).toBe(false)
})

test("Enter after navigation only is not claimed; arrows clear typed-ahead state", () => {
  const typer = createDraftTyper(() => keys)
  press(typer, "jk")
  expect(typer.claimReturn()).toBe(false)
  press(typer, "abc")
  typer.key({ name: "down" })
  expect(typer.claimReturn()).toBe(false)
})

test("a digit never answers at once; typed '2 files' + Enter answers nothing", async () => {
  const { questionDigit } = await import("../../src/component/prompt/dialog-draft")
  const typer = createDraftTyper(() => keys)
  const picks: number[] = []
  const moves: number[] = []
  const act = { claim: (s: string) => typer.claim(s), move: (i: number) => moves.push(i), pick: (i: number) => picks.push(i) }
  const type = (text: string) => {
    for (const ch of text) {
      if (ch === "2") questionDigit("2", 1, act)
      else typer.key({ name: ch === " " ? "space" : ch, sequence: ch })
    }
  }
  type("2 files")
  expect(picks).toEqual([])
  typer.key({ name: "return" })
  expect(typer.claimReturn()).toBe(true)
  expect(stashedDraft()).toBe("2 files")
})
