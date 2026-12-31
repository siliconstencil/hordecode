import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createMemo, For, onCleanup, onMount, Show } from "solid-js"
import type { BuiltinTuiPlugin } from "../builtins"
import { goUsage, loadGoUsage } from "../../component/go-usage"
import { formatUsageAge, goBar, goLevel, goRows } from "../../util/go-usage"

const id = "internal:sidebar-go-usage"

// Hidden unless an opencode-go API key is configured and the meters have loaded. One refresh every
// 5 minutes while mounted; the server answers from its 60 s cache, so a TUI adds at most 12 requests an hour.
const REFRESH_MS = 5 * 60_000

export function View(props: { api: TuiPluginApi; session_id?: string }) {
  const theme = () => props.api.theme.current
  // Hordecode G5: the meters belong to the opencode-go account (FEATURE-REFERENCE 6.2: shown while a
  // subscription key is connected), not to the session model. When the session's model runs on
  // another provider, say so under the title instead of implying the meters track this session.
  const other = createMemo(() => {
    if (!props.session_id) return
    const messages = props.api.state?.session?.messages(props.session_id) ?? []
    const last = messages.findLast((item) => item.role === "assistant") as { providerID?: string } | undefined
    return last?.providerID && last.providerID !== "opencode-go" ? last.providerID : undefined
  })
  const rows = createMemo(() => {
    const data = goUsage().data
    return data ? goRows(data) : []
  })
  const color = (level: ReturnType<typeof goLevel>) =>
    level === "danger" ? theme().error : level === "warning" ? theme().warning : theme().textMuted

  onMount(() => {
    void loadGoUsage(props.api.client)
    const timer = setInterval(() => void loadGoUsage(props.api.client, { force: true }), REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })

  return (
    <Show when={rows().length > 0}>
      <box flexShrink={0} gap={0}>
        <text fg={theme().text}>
          <b>Go usage</b>
        </text>
        <Show when={other()}>
          {(provider) => (
            <text fg={theme().textMuted} wrapMode="none">
              account; session on {provider()}
            </text>
          )}
        </Show>
        <For each={rows()}>
          {(row) => (
            <box flexDirection="row" justifyContent="space-between">
              <text fg={theme().text}>{row.label.padEnd(7)}</text>
              <text fg={color(goLevel(row))} wrapMode="none">
                {goBar(row.percent, 8)} {row.limited ? "limit" : `${Math.round(row.percent)}%`}
              </text>
            </box>
          )}
        </For>
        <Show when={goUsage().status === "unavailable"}>
          <text fg={theme().textMuted} wrapMode="none">
            {goUsage().at ? `stale, ${formatUsageAge(goUsage().at!)}` : "stale"}
          </text>
        </Show>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 120,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
