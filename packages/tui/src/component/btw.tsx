// BTW: the `/btw` side-question surface. One module owns both entry points so
// the palette command and the typed inline form behave identically:
//   - askSideQuestion: a question is already typed (inline `/btw <question>`).
//   - openSideQuestion: ask for the question first (palette / bare `/btw`).
// The ask runs in the background (no blocking dialog; the user keeps working,
// opencode 2.5.0 tui/src/feature-plugins/prompt/btw.tsx pattern), then a
// dismissible alert shows the answer. The answer enters the conversation only when the user picks
// "Use in prompt" (a real task asked in /btw had no way back to the session); it is
// placed on the prompt line for the user to edit and send, never sent on its own.
// Reference: MiMo 0.1.16 packages/cli/src/cli/cmd/tui/ui/dialog-prompt.tsx:120-215
// and packages/cli/src/cli/cmd/tui/routes/session/index.tsx:694-745.
import { createSignal } from "solid-js"
import { DialogAlert } from "../ui/dialog-alert"
import { DialogConfirm } from "../ui/dialog-confirm"
import { DialogPrompt } from "../ui/dialog-prompt"
import type { DialogContext } from "../ui/dialog"

export const BTW_SLASH = "/btw"
export const BTW_NO_SESSION = "Start a conversation before asking a side question."
export const BTW_DEFAULT_BUSY = "Thinking..."

export type SideQuestionModel = { providerID: string; modelID: string }

export type SideQuestionClient = {
  session: {
    ask: (input: {
      sessionID: string
      question: string
      providerID?: string
      modelID?: string
    }) => Promise<{ data?: { answer?: string }; error?: unknown }>
  }
}

/** `{ question }` for `/btw` and `/btw <text>`; undefined for any other input. */
export function matchBtwInput(input: string): { question: string } | undefined {
  const match = /^\/btw(?:[ \t\r\n]+([\s\S]*))?$/.exec(input)
  if (!match) return undefined
  return { question: (match[1] ?? "").trim() }
}

/** Empty text and the bare slash token are not questions; never send them. */
export function isBtwQuestionRefused(question: string) {
  const value = question.trim()
  return value.length === 0 || value === BTW_SLASH
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === "string" && message.length > 0) return message
  }
  return "Failed to ask side question"
}

type AskResult = { ok: true; answer: string } | { ok: false; error: string }

async function requestAnswer(input: {
  client: SideQuestionClient
  sessionID: string
  question: string
  model?: SideQuestionModel
}): Promise<AskResult> {
  try {
    const response = await input.client.session.ask({
      sessionID: input.sessionID,
      question: input.question,
      ...(input.model ? { providerID: input.model.providerID, modelID: input.model.modelID } : {}),
    })
    if (response.error !== undefined) return { ok: false, error: messageOf(response.error) }
    const answer = response.data?.answer
    if (typeof answer !== "string") return { ok: false, error: "Failed to ask side question" }
    return { ok: true, answer }
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
}

export type SideQuestionInput = {
  dialog: DialogContext
  client: SideQuestionClient
  sessionID: string | undefined
  model?: SideQuestionModel
  busyText?: string
  placeholder?: string
  onError?: (message: string) => void
  /** Called when the background ask starts, e.g. a toast "keep working". */
  onStart?: (question: string) => void
  /** 11q: put the question and answer on the main prompt line (not sent). */
  onHandoff?: (question: string, answer: string) => void
}

/** Prompt text for a handed-off side answer; the user edits and sends it. */
export function btwHandoffText(question: string, answer: string) {
  return `Side question I asked: ${question}\n\nAnswer I got:\n${answer}\n\n`
}

function unavailable(input: SideQuestionInput) {
  return DialogAlert.show(input.dialog, BTW_SLASH, BTW_NO_SESSION)
}

async function finish(input: SideQuestionInput, result: AskResult, active: () => boolean, question: string) {
  if (!active()) return
  if (!result.ok) {
    input.dialog.clear()
    input.onError?.(result.error)
    return
  }
  if (!input.onHandoff) {
    await DialogAlert.show(input.dialog, BTW_SLASH, result.answer)
    return
  }
  const use = await DialogConfirm.show(input.dialog, BTW_SLASH, result.answer, "close", "use in prompt", "cancel")
  // Enter keeps closing the answer as before; taking it to the prompt is a deliberate choice.
  if (use === true) input.onHandoff(question, result.answer)
}

/** Inline form: the question is already on the prompt line. Runs in the background. */
export function askSideQuestion(input: SideQuestionInput & { question: string }): Promise<void> {
  const question = input.question.trim()
  if (!input.sessionID) return unavailable(input)
  if (isBtwQuestionRefused(question)) return openSideQuestion(input)
  input.onStart?.(question)
  return requestAnswer({ ...input, sessionID: input.sessionID!, question }).then((result) =>
    finish(input, result, () => true, question),
  )
}

/** Palette / bare `/btw`: ask for the question, then keep the same dialog busy. */
export function openSideQuestion(input: SideQuestionInput): Promise<void> {
  if (!input.sessionID) return unavailable(input)
  return new Promise<void>((resolve) => {
    let dismissed = false
    const active = () => !dismissed
    function Asker() {
      const [busy, setBusy] = createSignal(false)
      return (
        <DialogPrompt
          title={BTW_SLASH}
          placeholder={input.placeholder ?? "Ask a side question..."}
          busy={busy()}
          busyText={input.busyText ?? BTW_DEFAULT_BUSY}
          onConfirm={(value) => {
            const question = value.trim()
            if (isBtwQuestionRefused(question)) {
              input.dialog.clear()
              resolve()
              return
            }
            // Close the prompt and answer in the background.
            input.dialog.clear()
            input.onStart?.(question)
            void requestAnswer({ ...input, sessionID: input.sessionID!, question }).then(async (result) => {
              await finish(input, result, () => true, question)
              resolve()
            })
          }}
          onCancel={() => resolve()}
        />
      )
    }
    input.dialog.replace(
      () => <Asker />,
      () => {
        dismissed = true
        resolve()
      },
    )
  })
}
