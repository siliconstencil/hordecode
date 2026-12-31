import { createSignal, useContext, type Accessor } from "solid-js"
import { createSimpleContext } from "./context/helper"

export const CTRL_C_EXIT_WINDOW_MS = 2000
export const TURN_STOP_WAIT_MS = 2000
export const NOTICE_INTERRUPTED = "Interrupted. Press ctrl+c again to exit"
export const NOTICE_PRESS_AGAIN = "Press ctrl+c again to exit"
export const NOTICE_STOPPING = "Stopping the current turn..."

export type CtrlCDecision = "arm" | "interrupt" | "exit"

export function decideCtrlC(input: {
  busy: boolean
  armedUntil: number | undefined
  now: number
}): CtrlCDecision {
  const armed = input.armedUntil !== undefined && input.now < input.armedUntil
  if (input.busy) return armed ? "exit" : "interrupt"
  return armed ? "exit" : "arm"
}

// Ctrl+C on a dialog that replaces the composer (permission prompt) during a busy turn:
// "stop" answers the dialog with its reject choice and interrupts the turn, so the press does
// what the "esc interrupt" row promises; otherwise the dialog keeps its own Ctrl+C meaning.
export function decideDialogCtrlC(input: { ctrlC: boolean; busy: boolean }): "stop" | "dialog" {
  return input.ctrlC && input.busy ? "stop" : "dialog"
}

export function isCtrlCPress(event: { name?: string; ctrl?: boolean } | undefined) {
  return event?.name === "c" && event.ctrl === true
}

export type ExitIntent = {
  notice: Accessor<string | undefined>
  armed: () => boolean
  disarm: () => void
  ctrlC: () => void
  exitCommand: () => void
  dispose: () => void
}

export function createExitIntent(input: {
  exit: () => void
  status: () => { type?: string } | undefined
  abort: () => Promise<unknown> | unknown
  windowMs?: number
  stopTimeoutMs?: number
  now?: () => number
}): ExitIntent {
  const windowMs = input.windowMs ?? CTRL_C_EXIT_WINDOW_MS
  const stopTimeoutMs = input.stopTimeoutMs ?? TURN_STOP_WAIT_MS
  const now = input.now ?? Date.now
  const [notice, setNotice] = createSignal<string | undefined>()
  let armedUntil: number | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let abortPromise: Promise<unknown> | undefined
  let abortSettled = true
  let exiting = false
  let disposed = false

  const clearNoticeTimer = () => {
    if (noticeTimer !== undefined) {
      clearTimeout(noticeTimer)
      noticeTimer = undefined
    }
  }

  const disarm = () => {
    armedUntil = undefined
    clearNoticeTimer()
    setNotice(undefined)
  }

  const arm = (message: string) => {
    clearNoticeTimer()
    armedUntil = now() + windowMs
    setNotice(message)
    noticeTimer = setTimeout(() => {
      noticeTimer = undefined
      disarm()
    }, windowMs)
  }

  const startAbort = () => {
    if (abortPromise) return abortPromise
    abortSettled = false
    let pending: Promise<unknown>
    try {
      pending = Promise.resolve(input.abort())
    } catch {
      pending = Promise.resolve()
    }
    abortPromise = pending
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        abortSettled = true
        // A later turn in the same TUI needs its own abort request.
        abortPromise = undefined
      })
    return abortPromise
  }

  const busy = () => {
    const status = input.status()
    return status !== undefined && status.type !== "idle"
  }

  const exitImmediate = () => {
    if (exiting || disposed) return
    exiting = true
    disarm()
    input.exit()
  }

  const stopAndExit = () => {
    if (exiting || disposed) return
    exiting = true
    disarm()
    const wait = busy() || !abortSettled
    if (wait) setNotice(NOTICE_STOPPING)
    const settled = startAbort()
    if (!wait) {
      setNotice(undefined)
      input.exit()
      return
    }
    let deadline: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      deadline = setTimeout(resolve, stopTimeoutMs)
    })
    void Promise.race([settled, timeout]).then(() => {
      if (deadline !== undefined) clearTimeout(deadline)
      if (disposed) return
      setNotice(undefined)
      input.exit()
    })
  }

  return {
    notice,
    armed: () => armedUntil !== undefined && now() < armedUntil,
    disarm,
    ctrlC() {
      if (exiting || disposed) return
      const decision = decideCtrlC({ busy: busy(), armedUntil, now: now() })
      if (decision === "interrupt") {
        void startAbort()
        arm(NOTICE_INTERRUPTED)
        return
      }
      if (decision === "exit") {
        if (busy() || !abortSettled) stopAndExit()
        else exitImmediate()
        return
      }
      arm(NOTICE_PRESS_AGAIN)
    },
    exitCommand() {
      if (exiting || disposed) return
      if (busy()) {
        stopAndExit()
        return
      }
      exitImmediate()
    },
    dispose() {
      disposed = true
      clearNoticeTimer()
      setNotice(undefined)
    },
  }
}

const exitIntentContext = createSimpleContext({
  name: "ExitIntent",
  init: (props: { value: ExitIntent }) => props.value,
})
export const { use: useExitIntent, provider: ExitIntentProvider } = exitIntentContext
// For surfaces that can render outside the app shell (dialogs mounted alone in tests): undefined there.
export const useExitIntentOptional = () => useContext(exitIntentContext.context)
