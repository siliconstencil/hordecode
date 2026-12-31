/* Adapted from opencode 2.5.0 packages/tui/src/routes/session/find-view.tsx for Hordecode 1.x TUI. */
import { createEffect, on, Show, For } from "solid-js"
import type { InputRenderable } from "@opentui/core"
import { useTheme } from "../../context/theme"
import { useDialog } from "../../ui/dialog"

export function FindBar(props: {
  query: string
  index: number
  count: number
  onInput: (value: string) => void
  onMove: (delta: 1 | -1) => void
  onClose: () => void
}) {
  const { theme } = useTheme()
  const dialog = useDialog()
  let input: InputRenderable | undefined

  const active = () => dialog.stack.length === 0

  const handler = (e: import("@opentui/core").KeyEvent) => {
    if (!active()) return
    if (e.name === "escape") {
      e.preventDefault()
      props.onClose()
      return
    }
    if (e.name === "return" || e.name === "enter") {
      e.preventDefault()
      props.onMove(e.shift ? -1 : 1)
      return
    }
    if (e.name === "down") {
      e.preventDefault()
      props.onMove(1)
      return
    }
    if (e.name === "up") {
      e.preventDefault()
      props.onMove(-1)
    }
  }

  // Refocus when find becomes active.
  createEffect(
    on(active, (ok) => {
      if (!ok) return
      setTimeout(() => {
        if (input && !input.isDestroyed) input.focus()
      }, 1)
    }),
  )

  return (
    <box width="100%" paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} flexShrink={0} backgroundColor={theme.backgroundPanel}>
      <box flexDirection="row" gap={1} alignItems="center">
        <text fg={theme.textMuted}>/find</text>
        <input
          ref={(r: InputRenderable) => {
            input = r
            setTimeout(() => r.focus(), 1)
          }}
          onKeyDown={handler}
          onInput={(value) => props.onInput(value)}
          value={props.query}
          focusedBackgroundColor={theme.backgroundElement}
          cursorColor={theme.primary}
          focusedTextColor={theme.text}
          placeholder="Find in session..."
          placeholderColor={theme.textMuted}
          flexGrow={1}
        />
        <text fg={theme.textMuted} wrapMode="none">
          <Show when={props.query} fallback={"Type to search"}>
            {props.count ? `${props.index + 1}/${props.count}` : "No matches"}
          </Show>
        </text>
        <text fg={theme.textMuted} wrapMode="none">enter next · shift+enter prev · esc close</text>
      </box>
    </box>
  )
}

export function HighlightText(props: {
  text: string
  ranges: { start: number; end: number }[]
  current?: number
  fg?: any
}) {
  const { theme } = useTheme()
  const parts = () => {
    const ranges = props.ranges
    if (ranges.length === 0) return [{ text: props.text, match: false, current: false }]
    const cuts = [...new Set([0, ...ranges.flatMap((r) => [r.start, r.end]), props.text.length])].sort((a, b) => a - b)
    return cuts.slice(1).flatMap((end, index) => {
      const start = cuts[index]!
      const value = props.text.slice(start, end)
      if (!value) return []
      const occurrence = ranges.findIndex((r) => r.start <= start && start < r.end)
      return [{ text: value, match: occurrence !== -1, current: occurrence === props.current }]
    })
  }

  return (
    <text fg={props.fg ?? theme.text} wrapMode="word">
      <For each={parts()}>
        {(part) => (
          <Show when={part.match} fallback={<span>{part.text}</span>}>
            <span style={{ bg: part.current ? theme.warning : theme.accent, fg: theme.background, bold: part.current }}>
              {part.text}
            </span>
          </Show>
        )}
      </For>
    </text>
  )
}
