import { TextAttributes } from "@opentui/core"
import { createMemo, For, Match, onMount, Show, Switch } from "solid-js"
import { useTheme } from "../context/theme"
import { useSDK } from "../context/sdk"
import { useDialog } from "../ui/dialog"
import { goUsage, loadGoUsage } from "./go-usage"
import { formatReset, formatUsageAge, goBar, goLevel, goRows } from "../util/go-usage"

// `/usage`: the OpenCode Go allowance windows. Opening the dialog always reloads (the server still answers
// from its 60 s cache). Shapes and wording follow dialog-status.tsx; theme keys only, no motion.
export function DialogGoUsage() {
  const sdk = useSDK()
  const dialog = useDialog()
  const { theme } = useTheme()
  onMount(() => void loadGoUsage(sdk.client, { force: true }))
  const rows = createMemo(() => {
    const data = goUsage().data
    return data ? goRows(data) : []
  })
  const color = (level: ReturnType<typeof goLevel>) =>
    level === "danger" ? theme.error : level === "warning" ? theme.warning : theme.textMuted

  return (
    <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          OpenCode Go usage
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <Switch>
        <Match when={rows().length > 0}>
          <box>
            <For each={rows()}>
              {(row) => (
                <box flexDirection="row" justifyContent="space-between" gap={2}>
                  <text fg={theme.text}>{row.label.padEnd(8)}</text>
                  <text fg={color(goLevel(row))} wrapMode="none">
                    {goBar(row.percent)} {String(Math.round(row.percent)).padStart(3)}%
                  </text>
                  <text fg={theme.textMuted} wrapMode="none">
                    {row.limited ? "limit reached, " : ""}resets {formatReset(row.resetsAt)}
                  </text>
                </box>
              )}
            </For>
          </box>
          <Show when={goUsage().status === "unavailable"}>
            <text fg={theme.textMuted} wrapMode="word">
              {`Go usage unavailable: ${goUsage().reason ?? "request failed"}. Showing last data from ${goUsage().at ? formatUsageAge(goUsage().at!) : "earlier"}.`}
            </text>
          </Show>
        </Match>
        <Match when={goUsage().status === "none"}>
          <text fg={theme.textMuted} wrapMode="word">
            No OpenCode Go API key is connected. Add one with /connect to see your Go usage.
          </text>
        </Match>
        <Match when={goUsage().status === "unavailable"}>
          <text fg={theme.textMuted} wrapMode="word">
            {`Go usage unavailable: ${goUsage().reason ?? "request failed"}.`}
          </text>
        </Match>
        <Match when={true}>
          <text fg={theme.textMuted}>Loading…</text>
        </Match>
      </Switch>
    </box>
  )
}
