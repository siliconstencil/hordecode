import { TextAttributes } from "@opentui/core"
import { createStore } from "solid-js/store"
import { Show } from "solid-js"
import open from "open"
import { useTheme } from "../context/theme"
import { useBindings } from "../keymap"
import { useLanguage } from "../context/language"
import { useDialog, type DialogContext } from "../ui/dialog"

export const FREE_AGREEMENT_KEY = "free_agreement_accepted"

// Model IDs that count as "free" and require the one-time agreement.
export const FREE_MODEL_IDS = new Set(["opencode-auto", "opencode-free"])

const TERMS_URL = "https://opencode.ai/legal/terms-of-service"
const PRIVACY_URL = "https://opencode.ai/legal/privacy-policy"

export function DialogAgreement(props: { onConfirm?: () => void; onCancel?: () => void }) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const t = useLanguage().t
  const [store, setStore] = createStore({
    active: "confirm" as "confirm" | "cancel",
  })

  const confirm = () => {
    dialog.clear()
    props.onConfirm?.()
  }
  const cancel = () => {
    dialog.clear()
    props.onCancel?.()
  }

  const other = () => setStore("active", store.active === "confirm" ? "cancel" : "confirm")
  // Through the keymap: a raw useKeyboard "return" or arrow never arrives (see dialog-switches.tsx).
  useBindings(() => ({
    bindings: [
      {
        key: "return",
        desc: "Choose",
        group: "Dialog",
        cmd: () => (store.active === "confirm" ? confirm() : cancel()),
      },
      { key: "left", desc: "Other button", group: "Dialog", cmd: other },
      { key: "right", desc: "Other button", group: "Dialog", cmd: other },
    ],
  }))

  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          {t("tui.dialog.agreement.title")}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => cancel()}>
          {t("tui.dialog.close_hint")}
        </text>
      </box>
      <box flexDirection="row" flexWrap="wrap">
        <text fg={theme.textMuted}>{t("tui.home.agreement.prefix")}</text>
        <text
          fg={theme.primaryText}
          attributes={TextAttributes.UNDERLINE}
          onMouseUp={() => open(TERMS_URL).catch(() => {})}
        >
          {t("tui.home.agreement.terms")}
        </text>
        <text fg={theme.textMuted}>{t("tui.home.agreement.separator")}</text>
        <text
          fg={theme.primaryText}
          attributes={TextAttributes.UNDERLINE}
          onMouseUp={() => open(PRIVACY_URL).catch(() => {})}
        >
          {t("tui.home.agreement.privacy")}
        </text>
        <Show when={t("tui.home.agreement.suffix")}>
          <text fg={theme.textMuted}>{t("tui.home.agreement.suffix")}</text>
        </Show>
      </box>
      <box paddingBottom={1}>
        <text fg={theme.textMuted}>{t("tui.dialog.agreement.message")}</text>
      </box>
      <box flexDirection="row" justifyContent="flex-end" paddingBottom={1} gap={1}>
        <box
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={store.active === "cancel" ? theme.primary : undefined}
          onMouseUp={() => cancel()}
        >
          <text fg={store.active === "cancel" ? theme.selectedListItemText : theme.textMuted}>
            {t("tui.dialog.confirm.cancel")}
          </text>
        </box>
        <box
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={store.active === "confirm" ? theme.primary : undefined}
          onMouseUp={() => confirm()}
        >
          <text fg={store.active === "confirm" ? theme.selectedListItemText : theme.textMuted}>
            {t("tui.dialog.agreement.confirm")}
          </text>
        </box>
      </box>
    </box>
  )
}

DialogAgreement.show = (
  dialog: DialogContext,
  options: { onConfirm: () => void; onClose?: () => void },
) => {
  dialog.replace(() => <DialogAgreement onConfirm={options.onConfirm} />, options.onClose)
}
