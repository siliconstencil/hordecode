import { createContext, useContext, type ParentProps, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useTheme } from "../context/theme"
import { useTerminalDimensions } from "@opentui/solid"
import { SplitBorder } from "../component/border"
import { TextAttributes } from "@opentui/core"
import z from "zod"
import { type TuiEvent } from "../event"
import { useLanguage } from "../context/language"
import { pushNotice, unseenAlerts, type NoticeEntry } from "../util/notice-history"

export type ToastOptions = z.infer<typeof TuiEvent.ToastShow.properties>

export function Toast() {
  const toast = useToast()
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()

  return (
    <Show when={toast.currentToast}>
      {(current) => (
        <box
          position="absolute"
          zIndex={4000}
          justifyContent="center"
          alignItems="flex-start"
          top={2}
          right={2}
          maxWidth={Math.min(60, dimensions().width - 6)}
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          backgroundColor={theme.backgroundPanel}
          borderColor={theme[current().variant]}
          border={["left", "right"]}
          customBorderChars={SplitBorder.customBorderChars}
        >
          <Show when={current().title}>
            <text attributes={TextAttributes.BOLD} marginBottom={1} fg={theme.text}>
              {current().title}
            </text>
          </Show>
          <text fg={theme.text} wrapMode="word" width="100%">
            {current().message}
          </text>
        </box>
      )}
    </Show>
  )
}

// A warning or error keeps the screen this long before the next one takes its place.
export const ALERT_MIN_MS = 4000
// More than this many waiting are left to the notice history alone.
export const ALERT_QUEUE_LIMIT = 3

const isAlert = (toast: { variant: string }) => toast.variant === "warning" || toast.variant === "error"

function init() {
  return createToasts(useLanguage().t)
}

export function createToasts(t: ReturnType<typeof useLanguage>["t"]) {
  const [store, setStore] = createStore({
    currentToast: null as ToastOptions | null,
    // Hordecode: bounded history of shown toasts (palette "Notices"), seenAt = last time the list was opened.
    history: [] as NoticeEntry[],
    seenAt: 0,
  })

  let timeoutHandle: NodeJS.Timeout | null = null
  let shownAt = 0
  let waiting: { toast: Omit<ToastOptions, "duration" | "details">; duration: number }[] = []

  const next = () => {
    const first = waiting.shift()
    if (first) display(first.toast, first.duration)
    else setStore("currentToast", null)
  }

  const display = (current: Omit<ToastOptions, "duration" | "details">, duration: number) => {
    setStore("currentToast", current as ToastOptions)
    shownAt = Date.now()
    if (timeoutHandle) clearTimeout(timeoutHandle)
    timeoutHandle = setTimeout(next, waiting.length > 0 ? Math.min(duration, ALERT_MIN_MS) : duration).unref()
  }

  const toast = {
    show(options: ToastOptions) {
      const { duration = 5000, details, ...currentToast } = options
      setStore("history", (list) =>
        pushNotice(list, {
          at: Date.now(),
          level: currentToast.variant,
          title: currentToast.title,
          // A coalesced burst keeps every line in the history; the toast itself shows the short form.
          message: details?.length ? details.join("\n") : currentToast.message,
        }),
      )
      // Alerts take turns: at startup the unknown-setting warning was covered after 0.4 s by the next one. Anything
      // else answers what the user just did and shows at once. opencode 2.5.0 ui/toast.tsx queues only while paused.
      const current = store.currentToast
      const left = shownAt + ALERT_MIN_MS - Date.now()
      if (!current || !isAlert(current) || !isAlert(currentToast) || (left <= 0 && waiting.length === 0)) {
        display(currentToast, duration)
        return
      }
      if (current.message === currentToast.message || waiting.some((item) => item.toast.message === currentToast.message))
        return
      if (waiting.length >= ALERT_QUEUE_LIMIT) return
      waiting.push({ toast: currentToast, duration })
      if (timeoutHandle) clearTimeout(timeoutHandle)
      timeoutHandle = setTimeout(next, Math.max(0, left)).unref()
    },
    error: (err: any) => {
      if (err instanceof Error)
        return toast.show({
          variant: "error",
          message: err.message,
        })
      toast.show({
        variant: "error",
        message: t("tui.toast.unknown_error"),
      })
    },
    get currentToast(): ToastOptions | null {
      return store.currentToast
    },
    get history(): readonly NoticeEntry[] {
      return store.history
    },
    get unseen(): number {
      return unseenAlerts(store.history, store.seenAt)
    },
    markSeen() {
      setStore("seenAt", Date.now())
    },
  }
  return toast
}

export type ToastContext = ReturnType<typeof init>

const ctx = createContext<ToastContext>()

export function ToastProvider(props: ParentProps) {
  const value = init()
  return <ctx.Provider value={value}>{props.children}</ctx.Provider>
}

export function useToast() {
  const value = useContext(ctx)
  if (!value) {
    throw new Error("useToast must be used within a ToastProvider")
  }
  return value
}

// For contexts that want to surface a toast when one is available but must not
// REQUIRE the toast stack (theme + terminal dimensions + border) as a dependency
// — a data context should not be untestable because of a presentation concern.
export function useToastOptional() {
  return useContext(ctx)
}
