import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, For, Show, createSignal } from "solid-js"
import { cronLabel, cronStatus, type CronSidebarItem } from "./cron-status"

const id = "internal:sidebar-cron"

function View(props: { api: TuiPluginApi }) {
  const [open, setOpen] = createSignal(true)
  const theme = () => props.api.theme.current
  const cronList = createMemo(() => {
    // TuiSidebarCronItem from plugin/src/tui.ts lacks name field but code accesses item.name
    const fn = props.api.state.cron as () => readonly CronSidebarItem[]
    return fn ? fn() : []
  })
  const cronCount = createMemo(() => cronList().filter((t) => (t.kind ?? "cron") !== "loop").length)
  const loopTasks = createMemo(() => cronList().filter((t) => t.kind === "loop"))
  const loopCount = createMemo(() => loopTasks().length)
  const total = createMemo(() => cronList().length)
  const collapsible = createMemo(() => total() > 2)

  return (
    <Show when={total() > 0}>
      <box flexShrink={0} gap={0}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        onMouseDown={() => collapsible() && setOpen((x) => !x)}
      >
        <text fg={theme().text}>
          <b>Loops</b>
        </text>
        <box flexDirection="row" gap={1}>
          <text fg={theme().textMuted}>
            {total() > 0 ? `${cronCount()} armed${loopCount() > 0 ? `, ${loopCount()} loop` : ""}` : "0 armed"}
          </text>
          <Show when={collapsible()}>
            <text fg={theme().textMuted}>{open() ? "▾" : "▸"}</text>
          </Show>
        </box>
      </box>

      <Show when={!collapsible() || open()}>
        <For each={cronList()}>
          {(item) => (
            <box flexDirection="row" gap={1}>
              <text flexShrink={0} fg={item.kind === "loop" ? theme().warning : (theme().primaryText ?? theme().primary)}>
                •
              </text>
              <text fg={theme().text} wrapMode="word">
                {item.name ?? item.id}{" "}
                <span style={{ fg: theme().textMuted }}>
                  {cronLabel(item)} -- {item.prompt.slice(0, 40)}
                </span>
                <Show when={cronStatus(item).text}>
                  {" "}
                  <span
                    style={{
                      fg:
                        cronStatus(item).level === "error"
                          ? theme().error
                          : cronStatus(item).level === "warning"
                            ? theme().warning
                            : theme().textMuted,
                    }}
                  >
                    ({cronStatus(item).text})
                  </span>
                </Show>
              </text>
            </box>
          )}
        </For>
      </Show>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 250,
    slots: {
      sidebar_content() {
        return <View api={api} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
