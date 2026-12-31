import type { JSX } from "solid-js"
import { useTheme } from "../context/theme"
import { useLanguage } from "../context/language"
import { useDialog, type DialogContext } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useSDK } from "../context/sdk"
import { useSync } from "../context/sync"
import { useToast } from "../ui/toast"
import { dict } from "../i18n/en"
import { useRoute } from "../context/route"
import { advisorEnabled, latestAdvisorReview, setAdvisorEnabled, type AdvisorReview } from "./advisor-state"

// Fork addition (FORK_ONLY). Edits the `experimental.advisor` config key (model, sensitivity, notes; on/off is
// a runtime toggle, see advisor-state.ts): an optional second model that
// reviews the agent and leaves notes. The server reads the key on every step, so no restart is needed.

export type AdvisorSensitivity = "low" | "default" | "high"
export type AdvisorMinSeverity = "nit" | "concern" | "blocker"

export type AdvisorSettings = {
  enabled?: boolean
  // "providerID/modelID"
  model?: string
  fallback?: string
  sensitivity?: AdvisorSensitivity
  min_severity?: AdvisorMinSeverity
  // Keys the dialog does not edit are kept as they are.
  triggers?: unknown
  max_notes?: number
  cooldown_steps?: number
  [key: string]: unknown
}

type ModelRef = { providerID: string; modelID: string }

type Translate = (key: string, vars?: Record<string, string | number>) => string

type AdvisorRow = "enabled" | "model" | "fallback" | "sensitivity" | "notes" | "chain"

// The generated SDK config type does not carry `experimental.advisor` yet, so it is declared here.
type ConfigWithAdvisor = {
  experimental?: { advisor?: AdvisorSettings }
}

type SensitivityOption = { value: AdvisorSensitivity; titleKey: string; descriptionKey: string }

const SENSITIVITY_OPTIONS: SensitivityOption[] = [
  {
    value: "low",
    titleKey: "tui.advisor.sensitivity.low.title",
    descriptionKey: "tui.advisor.sensitivity.low.description",
  },
  {
    value: "default",
    titleKey: "tui.advisor.sensitivity.default.title",
    descriptionKey: "tui.advisor.sensitivity.default.description",
  },
  {
    value: "high",
    titleKey: "tui.advisor.sensitivity.high.title",
    descriptionKey: "tui.advisor.sensitivity.high.description",
  },
]

// English fallback for callers without a language context (the pure helpers and their tests).
// Reads the English dictionary and interpolates {{name}} the same way the language context does.
const englishT: Translate = (key, vars) => {
  const template = dict[key] ?? key
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    const value = vars[name]
    return value !== undefined ? String(value) : match
  })
}

// Pure: the config patch written by the dialog. Unknown keys of `current` are kept. Exported for tests.
export function advisorPatch(current: AdvisorSettings, change: Partial<AdvisorSettings>) {
  return {
    experimental: {
      advisor: { ...current, ...change },
    },
  }
}

// Pure: the advisor chain for the dialog, read-only. Model, then the optional fallback, then the session's own
// model (always last), and any model skipped for this session with its reason.
export function advisorChainRows(settings: AdvisorSettings, review?: AdvisorReview, t: Translate = englishT) {
  const steps = [settings.model?.trim(), settings.fallback?.trim()].filter((value): value is string => !!value)
  return {
    chain: t("tui.advisor.chain", { value: [...steps, t("tui.advisor.session_model")].join(" > ") }),
    skipped: (review?.skipped ?? []).map((row) => t("tui.advisor.skipped", { model: row.model, reason: row.reason })),
  }
}

// Pure: row titles for the main view. Exported for tests.
export function advisorSummary(settings: AdvisorSettings, t: Translate = englishT) {
  const sensitivityTitle =
    SENSITIVITY_OPTIONS.find((option) => option.value === settings.sensitivity)?.titleKey ??
    "tui.advisor.sensitivity.default.title"
  const notesKey =
    settings.min_severity === "nit"
      ? "tui.advisor.notes.all"
      : settings.min_severity === "blocker"
        ? "tui.advisor.notes.blockers"
        : "tui.advisor.notes.important"
  return {
    enabled: t(advisorEnabled(settings) ? "tui.advisor.enabled.on" : "tui.advisor.enabled.off"),
    model: settings.model
      ? t("tui.advisor.model", { value: settings.model })
      : t("tui.advisor.model_not_set"),
    fallback: settings.fallback?.trim()
      ? t("tui.advisor.fallback", { value: settings.fallback })
      : t("tui.advisor.fallback_not_set"),
    sensitivity: t("tui.advisor.sensitivity", { value: t(sensitivityTitle) }),
    notes: t(notesKey),
  }
}

function readAdvisor(config: unknown): AdvisorSettings {
  return (config as ConfigWithAdvisor).experimental?.advisor ?? {}
}

// Splits at the first "/": provider IDs never contain one, model IDs may.
function parseModel(model: string | undefined): ModelRef | undefined {
  if (!model) return undefined
  const index = model.indexOf("/")
  if (index <= 0) return undefined
  return { providerID: model.slice(0, index), modelID: model.slice(index + 1) }
}

// Saves the patch and reports the outcome with a toast. Returns the saved settings, or undefined on failure.
async function saveAdvisor(
  sdk: ReturnType<typeof useSDK>,
  toast: ReturnType<typeof useToast>,
  t: Translate,
  current: AdvisorSettings,
  change: Partial<AdvisorSettings>,
): Promise<AdvisorSettings | undefined> {
  try {
    const res = await sdk.client.global.config.update({ config: advisorPatch(current, change) as any })
    if (res.error) {
      toast.show({ variant: "error", message: JSON.stringify(res.error) })
      return undefined
    }
  } catch (err) {
    toast.show({ variant: "error", message: err instanceof Error ? err.message : String(err) })
    return undefined
  }
  toast.show({ variant: "success", message: t("tui.advisor.updated"), duration: 3000 })
  return { ...current, ...change }
}

// Opens a sub-picker in place of the main view. Esc in the picker returns to the main view: dialog.replace
// calls the onClose given here when the picker is closed without a selection. A selection sets `done`
// before it navigates, so the picker's own navigation does not re-open the main view a second time.
function openSubPicker(
  dialog: DialogContext,
  settings: AdvisorSettings | undefined,
  render: (setDone: (value: boolean) => void) => JSX.Element,
) {
  let done = false
  const setDone = (value: boolean) => {
    done = value
  }
  dialog.replace(
    () => render(setDone),
    () => {
      if (done) return
      done = true
      // Back to the main view only when the picker left an empty stack (Esc); if another dialog
      // replaced it (for example a permission prompt), leave that dialog alone.
      queueMicrotask(() => {
        if (dialog.stack.length === 0) DialogAdvisor.show(dialog, settings)
      })
    },
  )
}

export function DialogAdvisor(props: { settings?: AdvisorSettings }) {
  const dialog = useDialog()
  const t = useLanguage().t
  const sdk = useSDK()
  const sync = useSync()
  const toast = useToast()
  const route = useRoute()

  // The latest review of the open session tells which models were skipped and why.
  const review = (): AdvisorReview | undefined => {
    if (route.data.type !== "session") return undefined
    const messages = Object.values(sync.data.message[route.data.sessionID] ?? {}).flat() // bucketed
    return latestAdvisorReview(messages, sync.data.part as never)
  }

  // The values just saved win over the sync store, which may lag behind the save.
  const settings = (): AdvisorSettings => props.settings ?? readAdvisor(sync.data.config)

  async function toggleEnabled() {
    const current = settings()
    const enabled = !advisorEnabled(current)
    // Turning the advisor on without a model opens the model picker; it turns the advisor on after a pick.
    if (enabled && !current.model) {
      DialogAdvisorModel.show(dialog, current, true)
      return
    }
    // On/off is a runtime toggle for this process (advisor-state.ts); it is never written to config.
    const error = await setAdvisorEnabled(sdk.client, enabled)
    if (error) {
      toast.show({ variant: "error", message: error })
      return
    }
    toast.show({
      variant: "success",
      message: t(enabled ? "tui.advisor.switched.on" : "tui.advisor.switched.off"),
      duration: 8000,
    })
    DialogAdvisor.show(dialog, current)
  }

  async function toggleNotes() {
    const current = settings()
    const min_severity: AdvisorMinSeverity = current.min_severity === "nit" ? "concern" : "nit"
    const next = await saveAdvisor(sdk, toast, t, current, { min_severity })
    if (next) DialogAdvisor.show(dialog, next)
  }

  // Read-only rows: the chain and any model skipped for this session (selecting one only reopens the view).
  const chainOptions = (current: AdvisorSettings): DialogSelectOption<AdvisorRow>[] => {
    const rows = advisorChainRows(current, review(), t)
    return [rows.chain, ...rows.skipped].map((title) => ({
      value: "chain" as const,
      title,
      onSelect: () => DialogAdvisor.show(dialog, settings()),
    }))
  }

  const options = (): DialogSelectOption<AdvisorRow>[] => {
    const current = settings()
    const summary = advisorSummary(current, t)
    return [
      { value: "enabled", title: summary.enabled, onSelect: () => void toggleEnabled() },
      { value: "model", title: summary.model, onSelect: () => DialogAdvisorModel.show(dialog, settings()) },
      {
        value: "fallback",
        title: summary.fallback,
        onSelect: () => DialogAdvisorModel.show(dialog, settings(), false, "fallback"),
      },
      {
        value: "sensitivity",
        title: summary.sensitivity,
        onSelect: () => DialogAdvisorSensitivity.show(dialog, settings()),
      },
      { value: "notes", title: summary.notes, onSelect: () => void toggleNotes() },
      ...chainOptions(current),
    ]
  }

  return <DialogSelect<AdvisorRow> title={t("tui.advisor.title")} flat={true} options={options()} />
}

DialogAdvisor.show = (dialog: DialogContext, settings?: AdvisorSettings) => {
  dialog.replace(() => <DialogAdvisor settings={settings} />)
}

export function DialogAdvisorSensitivity(props: {
  settings: AdvisorSettings
  setDone: (value: boolean) => void
}) {
  const dialog = useDialog()
  const t = useLanguage().t
  const sdk = useSDK()
  const toast = useToast()

  async function choose(value: AdvisorSensitivity) {
    // Set before the save so the picker's close does not re-open the main view; undone if the save fails.
    props.setDone(true)
    const next = await saveAdvisor(sdk, toast, t, props.settings, { sensitivity: value })
    if (next) DialogAdvisor.show(dialog, next)
    else props.setDone(false)
  }

  return (
    <DialogSelect<AdvisorSensitivity>
      title={t("tui.advisor.sensitivity_title")}
      flat={true}
      current={props.settings.sensitivity ?? "default"}
      options={SENSITIVITY_OPTIONS.map((option) => ({
        value: option.value,
        title: t(option.titleKey),
        description: t(option.descriptionKey),
        onSelect: () => void choose(option.value),
      }))}
    />
  )
}

DialogAdvisorSensitivity.show = (dialog: DialogContext, settings: AdvisorSettings) => {
  openSubPicker(dialog, settings, (setDone) => <DialogAdvisorSensitivity settings={settings} setDone={setDone} />)
}

export function DialogAdvisorModel(props: {
  settings: AdvisorSettings
  enableOnSelect?: boolean
  // Which key the pick writes: the main advisor model or the backup. Both persist to config the same way.
  field?: "model" | "fallback"
  setDone: (value: boolean) => void
}) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const t = useLanguage().t
  const sdk = useSDK()
  const sync = useSync()
  const toast = useToast()

  async function choose(ref: ModelRef) {
    // The model is a saved preference; on/off is not (advisor-state.ts).
    const value = `${ref.providerID}/${ref.modelID}`
    const change: Partial<AdvisorSettings> = props.field === "fallback" ? { fallback: value } : { model: value }
    // Set before the save so the picker's close does not re-open the main view; undone if the save fails.
    props.setDone(true)
    const next = await saveAdvisor(sdk, toast, t, props.settings, change)
    if (!next) {
      props.setDone(false)
      return
    }
    if (props.enableOnSelect) {
      const error = await setAdvisorEnabled(sdk.client, true)
      if (error) toast.show({ variant: "error", message: error })
    }
    DialogAdvisor.show(dialog, next)
  }

  const options = (): DialogSelectOption<ModelRef>[] => {
    const list: DialogSelectOption<ModelRef>[] = []
    for (const provider of sync.data.provider) {
      for (const model of Object.values(provider.models)) {
        if (model.status === "deprecated") continue
        const ref: ModelRef = { providerID: provider.id, modelID: model.id }
        list.push({
          value: ref,
          title: model.name ?? model.id,
          description: provider.name,
          category: provider.name,
          onSelect: () => void choose(ref),
        })
      }
    }
    return list
  }

  return (
    <DialogSelect<ModelRef>
      title={t(props.field === "fallback" ? "tui.advisor.fallback_title" : "tui.advisor.model_title")}
      flat={true}
      current={parseModel(props.field === "fallback" ? props.settings.fallback : props.settings.model)}
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1}>
          <text fg={theme.textMuted}>{t("tui.advisor.no_provider")}</text>
        </box>
      }
    />
  )
}

DialogAdvisorModel.show = (
  dialog: DialogContext,
  settings: AdvisorSettings,
  enableOnSelect?: boolean,
  field?: "model" | "fallback",
) => {
  openSubPicker(dialog, settings, (setDone) => (
    <DialogAdvisorModel settings={settings} enableOnSelect={enableOnSelect} field={field} setDone={setDone} />
  ))
}
