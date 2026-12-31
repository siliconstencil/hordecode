import { Show } from "solid-js"
import { useTheme } from "../context/theme"
import { useVisualMode } from "../context/visual"
import "opentui-spinner/solid"

// Inlined (not the shared <Spinner>) so the animated glyph occupies exactly
// one column inside the `[ ]` marker -- matching the width and trailing space
// of the static `[{glyph}] ` markers so every row's text aligns.
const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export interface TaskItemProps {
  id: string
  status: string
  summary: string
  owner?: string
  depth: number
  // False while the owning session and its subagent sessions are all idle: the row keeps its in-progress marker but the spinner stops redrawing.
  busy?: boolean
  // Active task with no event for 7 days: dimmed, static marker, "stale" label. Display only.
  stale?: boolean
}

// The animated spinner only runs for an in-progress task whose session tree is working; every other case draws a static marker.
export function taskSpinnerActive(input: { running: boolean; motion: boolean; busy?: boolean }) {
  return input.running && input.motion && input.busy !== false
}

// Static marker inside `[ ]` for a task that is not running.
export function taskGlyph(status: string) {
  return status === "done" ? "✓" : status === "blocked" ? "⏸" : status === "abandoned" ? "✗" : " "
}

export function TaskItem(props: TaskItemProps) {
  const { theme } = useTheme()
  const visual = useVisualMode()
  const running = () => props.status === "in_progress" && !props.stale
  // A function, not a value read once: the sidebar renders rows with <Index>, which keeps a row's component
  // and changes its props when a task moves from open to done, so the marker has to follow props.status.
  const glyph = () => taskGlyph(props.status)
  const fg = () => (running() ? theme.warning : theme.textMuted)
  const indent = "  ".repeat(props.depth)

  return (
    <box flexDirection="row" gap={0}>
      <text flexShrink={0} style={{ fg: fg() }}>
        {indent}
      </text>
      <Show
        when={running()}
        fallback={
          <text flexShrink={0} style={{ fg: fg() }}>
            [{glyph()}]{" "}
          </text>
        }
      >
        <box flexShrink={0} flexDirection="row" gap={0}>
          <text style={{ fg: theme.warning }}>[</text>
          <Show
            when={taskSpinnerActive({ running: running(), motion: visual.motion(), busy: props.busy })}
            fallback={<text style={{ fg: theme.warning }}>•</text>}
          >
            <spinner frames={spinnerFrames} interval={80} color={theme.warning} />
          </Show>
          <text style={{ fg: theme.warning }}>]{" "}</text>
        </box>
      </Show>
      <text flexGrow={1} wrapMode="none" style={{ fg: fg() }}>
        <span style={{ fg: theme.textMuted }}>{props.id}</span> {props.summary}
        <Show when={props.stale}>
          <span style={{ fg: theme.textMuted }}> (stale)</span>
        </Show>
      </text>
    </box>
  )
}
