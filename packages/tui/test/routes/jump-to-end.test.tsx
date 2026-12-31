import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { ScrollBoxRenderable } from "@opentui/core"
import { createSignal, For } from "solid-js"
import { awayFromEnd, jumpLabel, whileTyping } from "../../src/routes/session/jump-to-end"

describe("jump to the end of the conversation", () => {
  test("only keys with a modifier act while the prompt has focus", () => {
    const last = { cmd: "session.last", key: "ctrl+end,ctrl+alt+g,end" }
    expect(whileTyping([last])).toEqual([{ cmd: "session.last", key: "ctrl+end,ctrl+alt+g" }])
    expect(whileTyping([{ cmd: "session.last", key: "end" }])).toEqual([])
    expect(whileTyping([{ cmd: "session.last", key: "shift+end" }])).toEqual([])
  })

  test("the line counts what arrived and names the key", () => {
    expect(jumpLabel(0, "ctrl+end")).toBe(" Jump to the end (ctrl+end) \u2193 ")
    expect(jumpLabel(1, "ctrl+end")).toBe(" 1 new message (ctrl+end) \u2193 ")
    expect(jumpLabel(3, undefined)).toBe(" 3 new messages \u2193 ")
  })

  test("away only after scrolling up, still away when more arrives, back at the end afterwards", async () => {
    let scroll: ScrollBoxRenderable | undefined
    const [rows, setRows] = createSignal(40)
    const app = await testRender(
      () => (
        <scrollbox ref={(r) => (scroll = r)} height={10} stickyScroll stickyStart="bottom">
          <For each={Array.from({ length: rows() }, (_, i) => i)}>{(i) => <text>row {i}</text>}</For>
        </scrollbox>
      ),
      { width: 40, height: 10 },
    )
    try {
      await app.renderOnce()
      expect(awayFromEnd(scroll!)).toBe(false)
      scroll!.scrollBy(-10)
      expect(awayFromEnd(scroll!)).toBe(true)
      setRows(60)
      await app.renderOnce()
      expect(awayFromEnd(scroll!)).toBe(true)
      scroll!.scrollTo(scroll!.scrollHeight)
      expect(awayFromEnd(scroll!)).toBe(false)
      setRows(80)
      await app.renderOnce()
      await app.renderOnce()
      expect(awayFromEnd(scroll!)).toBe(false)
    } finally {
      app.renderer.destroy()
    }
  })
})
