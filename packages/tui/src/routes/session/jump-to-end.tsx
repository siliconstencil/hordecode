import type { ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { useTheme } from "../../context/theme"

// Hordecode-own (opencode 1.19.6 and MiMo 0.1.12 show nothing here): someone who scrolled up
// had to drag the scrollbar back, because the "last message" key only works while the prompt has no focus.

/** Rows below the visible part; a line or two of drift is still the end. */
const NEAR = 2

export function awayFromEnd(scroll: Pick<ScrollBoxRenderable, "scrollHeight" | "scrollTop" | "viewport">) {
  return scroll.scrollHeight - scroll.viewport.height - scroll.scrollTop > NEAR
}

/** The keys of first/last message that may act while the prompt has focus: plain home and end move its cursor. */
export function whileTyping<T extends { key: unknown }>(bindings: readonly T[]): T[] {
  return bindings.flatMap((binding) => {
    if (typeof binding.key !== "string") return []
    // A key is a list, "ctrl+end,ctrl+alt+g,end".
    const key = binding.key
      .split(",")
      .filter((item) => /(ctrl|alt|meta|super)\+|</.test(item))
      .join(",")
    return key ? [{ ...binding, key }] : []
  })
}

export function jumpLabel(count: number, key: string | undefined) {
  const text = count > 0 ? `${count} new message${count === 1 ? "" : "s"}` : "Jump to the end"
  return ` ${text}${key ? ` (${key})` : ""} ↓ `
}

/** One line over the gap above the prompt, only while the end of the conversation is out of sight. */
export function JumpToEnd(props: {
  scroll: () => ScrollBoxRenderable | undefined
  messages: () => number
  shortcut: () => string | undefined
  onJump: () => void
}) {
  const { theme } = useTheme()
  const [away, setAway] = createSignal(false)
  const [seen, setSeen] = createSignal(0)
  const check = () => {
    const scroll = props.scroll()
    if (!scroll || scroll.isDestroyed) return
    const next = awayFromEnd(scroll)
    if (next && !away()) setSeen(props.messages())
    setAway(next)
  }
  createEffect(
    on(props.scroll, (scroll) => {
      if (!scroll) return
      const bar = scroll.verticalScrollBar
      bar.on("change", check)
      onCleanup(() => bar.off("change", check))
    }),
  )
  return (
    <Show when={away()}>
      <box position="absolute" top={-1} left={0} width="100%" height={1} alignItems="center">
        <text fg={theme.text} bg={theme.backgroundElement} onMouseUp={() => props.onJump()}>
          {jumpLabel(props.messages() - seen(), props.shortcut())}
        </text>
      </box>
    </Show>
  )
}
