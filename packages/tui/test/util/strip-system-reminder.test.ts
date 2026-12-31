import { expect, test } from "bun:test"
import { displayText, stripSystemReminderBlocks } from "../../src/util/strip-system-reminder"

const quoted = "Here is the tag:\n\n```xml\n<system-reminder>keep me</system-reminder>\n```"

test("an assistant answer keeps a quoted system-reminder tag", () => {
  expect(displayText({ text: quoted })).toBe(quoted)
})

test("synthetic parts still hide the injected system-reminder blocks", () => {
  expect(displayText({ text: `before\n<system-reminder>injected</system-reminder>\nafter`, synthetic: true })).toBe(
    "before\n\nafter",
  )
  expect(displayText({ text: "<system-reminder>only</system-reminder>", synthetic: true })).toBe("")
})

test("plain text is unchanged for both synthetic and answer parts", () => {
  expect(displayText({ text: "plain answer" })).toBe("plain answer")
  expect(displayText({ text: "plain synthetic", synthetic: true })).toBe("plain synthetic")
  expect(stripSystemReminderBlocks("user <system-reminder>injected</system-reminder> text")).toBe("user  text")
})
