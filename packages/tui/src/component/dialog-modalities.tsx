import { TextAttributes } from "@opentui/core"
import { createStore } from "solid-js/store"
import { For, onMount } from "solid-js"
import { useKeyboard } from "@opentui/solid"
import { useTheme } from "../context/theme"
import { useBindings } from "../keymap"
import { useDialog, type DialogContext } from "../ui/dialog"
import { useSDK } from "../context/sdk"
import { useSync } from "../context/sync"
import { useLocal } from "../context/local"
import { useToast } from "../ui/toast"

// Ported from MiMo 0.1.18 packages/cli/src/cli/cmd/tui/component/dialog-modalities.tsx. Marks which inputs the current model accepts; writes provider.<id>.models.<id>.modalities to the global
// config, the same key a hand edit uses (config/provider.ts modalities). Strings are inline (no i18n keys here).

const MODALITIES = ["image", "audio", "video", "pdf"] as const
type Modality = (typeof MODALITIES)[number]
type Caps = { input?: Partial<Record<string, boolean>>; output?: Partial<Record<string, boolean>> }

export function DialogModalities() {
  const dialog = useDialog()
  const { theme } = useTheme()
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  const toast = useToast()

  const current = local.model.current()
  const provider = current ? sync.data.provider.find((p) => p.id === current.providerID) : undefined
  const model = provider && current ? provider.models[current.modelID] : undefined
  const caps = (model as { capabilities?: Caps } | undefined)?.capabilities

  const [store, setStore] = createStore({
    ...(Object.fromEntries(MODALITIES.map((m) => [m, caps?.input?.[m] ?? false])) as Record<Modality, boolean>),
    active: 0,
  })

  onMount(() => dialog.setSize("medium"))

  useKeyboard((evt) => {
    if (evt.ctrl && evt.name === "p") {
      setStore("active", (store.active - 1 + MODALITIES.length) % MODALITIES.length)
      evt.preventDefault()
    }
    if (evt.ctrl && evt.name === "n") {
      setStore("active", (store.active + 1) % MODALITIES.length)
      evt.preventDefault()
    }
    if (evt.name === "space" || evt.name === " ") {
      const modality = MODALITIES[store.active]
      setStore(modality, !store[modality])
      evt.preventDefault()
    }
  })

  // Through the keymap: a raw useKeyboard "return" or arrow never arrives (see dialog-switches.tsx).
  useBindings(() => ({
    bindings: [
      { key: "return", desc: "Save", group: "Dialog", cmd: () => void save() },
      {
        key: "up",
        desc: "Previous",
        group: "Dialog",
        cmd: () => setStore("active", (store.active - 1 + MODALITIES.length) % MODALITIES.length),
      },
      {
        key: "down",
        desc: "Next",
        group: "Dialog",
        cmd: () => setStore("active", (store.active + 1) % MODALITIES.length),
      },
    ],
  }))

  async function save() {
    if (!current) return
    // Same guard as dialog-context-limit.tsx: the save disposes the instance, which would stop running turns.
    if (Object.values(sync.data.session_status).some((status) => status.type !== "idle")) {
      toast.show({ variant: "error", message: "Cannot change modalities while sessions are busy", duration: 4000 })
      return
    }
    const input = ["text" as const, ...MODALITIES.filter((m) => store[m])]
    const known = (["text", "audio", "image", "video", "pdf"] as const).filter((m) => caps?.output?.[m])
    // A model without output data must not be saved as one that outputs nothing.
    const output = known.length > 0 ? known : ["text" as const]
    const patch = {
      provider: { [current.providerID]: { models: { [current.modelID]: { modalities: { input, output } } } } },
    }
    const res = await sdk.client.global.config.update({ config: patch as any })
    if (res.error) {
      toast.show({ variant: "error", message: JSON.stringify(res.error) })
      return
    }
    await sdk.client.instance.dispose()
    await sync.bootstrap()
    dialog.clear()
    toast.show({ variant: "success", message: `Input modalities saved: ${input.join(", ")}`, duration: 3000 })
  }

  if (!current || !model) {
    toast.show({ variant: "error", message: "Select a model first.", duration: 3000 })
    dialog.clear()
    return <></>
  }

  return (
    <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          {`Input modalities: ${model.name ?? current.modelID}`}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <box flexDirection="column" paddingTop={1}>
        <For each={[...MODALITIES]}>
          {(modality, index) => (
            <box
              flexDirection="row"
              gap={2}
              paddingLeft={1}
              backgroundColor={store.active === index() ? theme.backgroundElement : undefined}
              onMouseUp={() => {
                setStore("active", index())
                setStore(modality, !store[modality])
              }}
            >
              <text fg={store.active === index() ? theme.primary : theme.textMuted}>{store[modality] ? "[x]" : "[ ]"}</text>
              <text fg={store.active === index() ? theme.primary : theme.text}>{modality}</text>
            </box>
          )}
        </For>
      </box>
      <text fg={theme.textMuted} paddingTop={1}>
        <span style={{ fg: theme.text }}>space</span> toggle, <span style={{ fg: theme.text }}>return</span> save (text is
        always on)
      </text>
    </box>
  )
}

DialogModalities.show = (dialog: DialogContext) => {
  dialog.replace(() => <DialogModalities />)
}
