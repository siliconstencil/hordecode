import { createMemo, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { Log } from "@opencode-ai/core/util"
import { useTheme } from "../../context/theme"
import { useSync } from "../../context/sync"
import { useConnected } from "../../component/use-connected"
import { createStore } from "solid-js/store"
import { useRoute } from "../../context/route"
import { SplitBorder } from "../../ui/border"
import { useToastOptional } from "../../ui/toast"

const MAX_WELCOME_CYCLES = 6
const log = Log.create({ service: "tui.footer" })

export function Footer() {
  const { theme } = useTheme()
  const sync = useSync()
  const route = useRoute()
  const permissions = createMemo(() => {
    if (route.data.type !== "session") return []
    return sync.data.permission[route.data.sessionID] ?? []
  })
  const connected = useConnected()
  // Hordecode: warnings/errors shown as toasts since the Notices dialog was last opened.
  const toast = useToastOptional()
  const unseen = createMemo(() => toast?.unseen ?? 0)

  const [store, setStore] = createStore({
    welcome: false,
  })

  onMount(() => {
    const timeouts: ReturnType<typeof setTimeout>[] = []
    let cycles = 0

    function tick() {
      if (connected()) return
      if (cycles >= MAX_WELCOME_CYCLES) {
        if (store.welcome) setStore("welcome", false)
        log.warn(`welcome hint gave up after ${MAX_WELCOME_CYCLES} cycles without a connection`)
        return
      }
      cycles += 1
      if (!store.welcome) {
        setStore("welcome", true)
        timeouts.push(setTimeout(() => tick(), 5000))
        return
      }

      if (store.welcome) {
        setStore("welcome", false)
        timeouts.push(setTimeout(() => tick(), 10_000))
        return
      }
    }
    timeouts.push(setTimeout(() => tick(), 10_000))

    onCleanup(() => {
      timeouts.forEach(clearTimeout)
    })
  })

  return (
    <Show when={permissions().length > 0 || store.welcome || unseen() > 0}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        gap={1}
        flexShrink={0}
        paddingTop={0}
        paddingBottom={0}
        border={["top" as const]}
        borderColor={theme.borderSubtle}
        customBorderChars={SplitBorder.customBorderChars}
      >
        <box flexDirection="row" gap={1} flexShrink={1} minWidth={0} />
        <box gap={2} flexDirection="row" flexShrink={0}>
          <Switch>
            <Match when={store.welcome}>
              <text fg={theme.text}>
                Get started <span style={{ fg: theme.warning }}>/connect</span>
              </text>
            </Match>
            <Match when={connected()}>
              <Show when={permissions().length > 0}>
                <text fg={theme.warning}>
                  <span>△</span> {permissions().length} Permission
                  {permissions().length > 1 ? "s" : ""}
                </text>
              </Show>
              <Show when={unseen() > 0}>
                <text fg={theme.warning}>
                  {unseen()} notice{unseen() > 1 ? "s" : ""} <span style={{ fg: theme.textMuted }}>/notices</span>
                </text>
              </Show>
            </Match>
          </Switch>
        </box>
      </box>
    </Show>
  )
}
