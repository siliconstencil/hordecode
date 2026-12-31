import type { TuiPlugin, TuiPluginApi, TuiPluginModule, TuiSidebarContractSync } from "@opencode-ai/plugin/tui"
import { createMemo, Show } from "solid-js"

// Hordecode-own (UXEYE G12): /contract had no on-screen state; this mirrors the Goal section
// (sidebar/goal.tsx). A finished contract stays with its reason until /contract clear.
const id = "internal:sidebar-contract"

export type ContractTone = "active" | "success" | "error" | "warning"

export function contractStatusLine(c: TuiSidebarContractSync): { tone: ContractTone; text: string } {
  const criteria = `${c.passed}/${c.total} criteria passed`
  const reentries = c.reentries > 0 ? ` · ${c.reentries} re-entr${c.reentries === 1 ? "y" : "ies"}` : ""
  const reason = c.reason ? `: ${c.reason}` : ""
  if (c.status === "active") return { tone: "active", text: `active · ${criteria}${reentries}${c.unattended ? " · unattended" : ""}` }
  if (c.status === "verified") return { tone: "success", text: `verified · ${criteria}` }
  if (c.status === "failed") return { tone: "error", text: `failed${reason}` }
  return { tone: "warning", text: `${c.status}${reason}` }
}

function View(props: { api: TuiPluginApi; session_id: string }) {
  const theme = () => props.api.theme.current
  const contract = createMemo(() => props.api.state.session.contract?.(props.session_id))
  const line = createMemo(() => {
    const c = contract()
    return c ? contractStatusLine(c) : undefined
  })
  const dot = createMemo(() => {
    const tone = line()?.tone
    if (tone === "success") return theme().success
    if (tone === "error") return theme().error
    if (tone === "warning") return theme().warning
    return theme().primaryText ?? theme().primary
  })

  return (
    <Show when={contract()}>
      {(c) => (
        <box flexShrink={0} gap={0}>
          <text fg={theme().text}>
            <b>Contract</b>
          </text>
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={theme().primaryText ?? theme().primary}>
              •
            </text>
            <text fg={theme().textMuted} wrapMode="word">
              {c().objective}
            </text>
          </box>
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={dot()}>
              •
            </text>
            <text fg={theme().textMuted} wrapMode="word">
              {line()!.text}
            </text>
          </box>
        </box>
      )}
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 360,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: TuiPluginModule & { id: string } = {
  id,
  tui,
}

export default plugin
