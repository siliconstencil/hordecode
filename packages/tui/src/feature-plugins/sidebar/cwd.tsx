import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { Global } from "@opencode-ai/core/global"
import { homeRelativeDirectory, sessionDirectory } from "../../util/session-location"

const id = "internal:sidebar-cwd"

export function sidebarDirectory(
  session: Parameters<typeof sessionDirectory>[0] | undefined,
  instanceDirectory: string | undefined,
): string | undefined {
  return (session ? sessionDirectory(session) : undefined) || instanceDirectory || undefined
}

function View(props: { api: TuiPluginApi; session_id: string }) {
  const theme = () => props.api.theme.current
  const directory = createMemo(() => {
    // The instance directory while the session row is not in the store yet, so the heading is never empty.
    return sidebarDirectory(props.api.state.session.get(props.session_id), props.api.state.path.directory)
  })
  const [foreignBranch, setForeignBranch] = createSignal<string | undefined>()
  createEffect(() => {
    const dir = directory()
    setForeignBranch(undefined)
    if (!dir || dir === props.api.state.path.directory) return
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    void props.api.client.vcs
      .get({ directory: dir })
      .then((x) => {
        if (!cancelled) setForeignBranch(x.data?.branch)
      })
      .catch(() => undefined)
  })
  const branch = createMemo(() => {
    const dir = directory()
    if (!dir) return undefined
    if (dir === props.api.state.path.directory) return props.api.state.vcs?.branch
    return foreignBranch()
  })
  const display = createMemo(() => homeRelativeDirectory(directory() ?? "", Global.Path.home))

  return (
    <box flexShrink={0} gap={0}>
      <text fg={theme().text}>
        <b>Directory</b>
      </text>
      <text fg={theme().textMuted} wrapMode="char">
        {display()}
        <Show when={branch()}>
          {(b) => <span style={{ fg: theme().textMuted }}>:<span style={{ fg: theme().text }}>{b()}</span></span>}
        </Show>
      </text>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 125,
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
