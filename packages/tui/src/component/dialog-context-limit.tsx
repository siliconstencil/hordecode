import { TextAttributes } from "@opentui/core"
import { createMemo } from "solid-js"
import { DialogSelect } from "../ui/dialog-select"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useDialog, type DialogContext } from "../ui/dialog"
import { useSDK } from "../context/sdk"
import { useSync } from "../context/sync"
import { useLocal } from "../context/local"
import { useToast } from "../ui/toast"
import { useTheme } from "../context/theme"
import { useRoute } from "../context/route"
import { limitCheck, startLoad } from "../util/context-limit-floor"

const TIERS = [200_000, 300_000, 500_000, 1_000_000]

type Choice = number | "default" | "custom"

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
  if (value >= 1000) return `${Math.round(value / 1000)}K`
  return String(value)
}

function parseQuantity(raw: string, hard: number): number | undefined {
  const s = raw.trim()
  if (!s) return undefined
  if (s.endsWith("%")) {
    const pct = Number(s.slice(0, -1))
    if (!Number.isFinite(pct)) return undefined
    return Math.floor((hard * pct) / 100)
  }
  const m = s.match(/^([\d.]+)\s*([KkMm])?$/)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num)) return undefined
  const suffix = (m[2] ?? "").toLowerCase()
  if (suffix === "k") return Math.floor(num * 1000)
  if (suffix === "m") return Math.floor(num * 1_000_000)
  return Math.floor(num)
}

export function DialogContextLimit() {
  const dialog = useDialog()
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  const toast = useToast()
  const { theme } = useTheme()
  const route = useRoute()

  const selected = local.model.current()
  const model = () =>
    selected ? sync.data.provider.find((item) => item.id === selected.providerID)?.models[selected.modelID] : undefined
  // Hordecode G4: a Custom value at or below the start-load floor is saved only when entered twice.
  let pending: number | undefined

  async function save(value: number | undefined) {
    if (!selected) return
    const key = `${selected.providerID}/${selected.modelID}`
    if (Object.values(sync.data.session_status).some((status) => status.type !== "idle")) {
      toast.show({ variant: "error", message: "Cannot change context limit while sessions are busy", duration: 4000 })
      return
    }
    const existing = (sync.data.config.compaction as { max_context?: unknown } | undefined)?.max_context
    if (existing !== undefined && typeof existing !== "object") {
      toast.show({ variant: "error", message: "Existing max_context is scalar, cannot merge", duration: 6000 })
      return
    }
    const res = await sdk.client.global.config.update({
      config: { compaction: { max_context: { [key]: value ?? 0 } } } as never,
    })
    if (res.error) {
      toast.show({ variant: "error", message: JSON.stringify(res.error) })
      return
    }
    await sdk.client.instance.dispose()
    await sync.bootstrap()
    dialog.clear()
    toast.show({
      variant: "success",
      message: value === undefined ? `Cleared context limit for ${key}` : `Saved context limit for ${key}: ${formatTokens(value)}`,
      duration: 3000,
    })
  }

  // A value core ignores (overflow.ts budget) is refused with the reason, never saved.
  function refuse(value: number, check: ReturnType<typeof limitCheck>) {
    toast.show({
      variant: "error",
      message:
        check.ignoredAs === "window"
          ? `${formatTokens(value)} is at or above the model window (${formatTokens(check.hard)}): no limit would apply. Choose Default or a smaller value.`
          : `${formatTokens(value)} is at or below the output and compaction reserves (${formatTokens(check.reserved)}) and would be ignored. Enter a value above ${formatTokens(check.reserved)}.`,
      duration: 8000,
    })
  }

  if (!selected) {
    toast.show({ variant: "error", message: "No model selected", duration: 3000 })
    dialog.clear()
    return <></>
  }

  const options = createMemo(() => {
    return [
      {
        title: `Default`,
        value: "default" as Choice,
        description: "Use the full model window",
      },
      ...TIERS.map((tier) => ({
        title: formatTokens(tier),
        value: tier as Choice,
        description: `${formatTokens(tier)} context window`,
      })),
      {
        title: "Custom",
        value: "custom" as Choice,
        description: "Enter a custom value",
      },
    ]
  })

  return (
    <DialogSelect<Choice>
      title={`Context limit: ${selected.providerID}/${selected.modelID}`}
      options={options()}
      onSelect={(option) => {
        if (option.value === "custom") {
          dialog.replace(() => (
            <DialogPrompt
              title="Custom context limit"
              placeholder="300K"
              description={() => (
                <text fg={theme.textMuted} attributes={TextAttributes.NONE}>
                  Enter a value like 300K or 50%
                </text>
              )}
              onConfirm={(raw) => {
                // Hordecode G4: a percent is taken of the selected model's window, not a fixed 1M.
                const info = model()
                const hard = info?.limit?.input || info?.limit?.context || 1_000_000
                const parsed = parseQuantity(raw, hard)
                if (parsed === undefined) {
                  toast.show({ variant: "error", message: `Invalid value: ${raw}` })
                  return
                }
                if (info) {
                  const messages =
                    route.data.type === "session" ? Object.values(sync.data.message[route.data.sessionID] ?? {}).flat() : []
                  const check = limitCheck({ value: parsed, cfg: sync.data.config, model: info, load: startLoad(messages as never) })
                  // Core would ignore this value, so it is refused, not saved as a dead limit.
                  if (check.ignored) {
                    refuse(parsed, check)
                    return
                  }
                  if (check.low && pending !== parsed) {
                    pending = parsed
                    toast.show({
                      variant: "warning",
                      message: `${formatTokens(parsed)} is at or below the start load floor (${formatTokens(check.floor)}): every turn would compact. Enter it again to save anyway.`,
                      duration: 8000,
                    })
                    return
                  }
                }
                void save(parsed)
              }}
              onCancel={() => dialog.clear()}
            />
          ))
          return
        }
        const info = model()
        if (typeof option.value === "number" && info) {
          const check = limitCheck({ value: option.value, cfg: sync.data.config, model: info, load: 0 })
          if (check.ignored) {
            refuse(option.value, check)
            return
          }
        }
        void save(option.value === "default" ? undefined : option.value)
      }}
    />
  )
}

DialogContextLimit.show = (dialog: DialogContext) => {
  dialog.replace(() => <DialogContextLimit />)
}
