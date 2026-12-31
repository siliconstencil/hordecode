import { onCleanup } from "solid-js"
import { useKeyboard } from "@opentui/solid"
import { appendToDraft, trimDraft } from "."

// Hordecode-own (dialog draft, see appendToDraft): while a permission or question prompt stands in
// for the composer, printable keys the prompt does not use go to the composer draft, so the draft
// survives the prompt being answered, rejected or interrupted with Ctrl+C. Return, escape, tab and
// arrows keep their upstream meaning; letter and digit prompt keys follow the typing rule below.
function printable(evt: { sequence?: string; ctrl?: boolean; meta?: boolean; option?: boolean }) {
  if (evt.ctrl || evt.meta || evt.option) return undefined
  const seq = evt.sequence
  if (!seq || seq.length !== 1 || seq < " " || seq === "\x7f") return undefined
  return seq
}

// Typing: prompt keys (for example "h" of "hello") keep their prompt binding until an ordinary
// character shows the user is writing; the held keys are then flushed into the draft with it. While
// writing, the prompt bindings for those keys hand them to the draft instead (`claimDraftKey`) and do
// not move the selection. A non-printable key (arrows, return, escape, tab) ends the word and drops
// held keys, so plain h/l navigation leaves no text.
export type DraftTyper = {
  key: (evt: { name?: string; sequence?: string; ctrl?: boolean; meta?: boolean; option?: boolean }) => void
  claim: (seq: string) => boolean
  // True once when text reached the draft since the last navigation key; the prompt's return
  // binding then skips, so Enter that ends typed-ahead text never answers the prompt.
  claimReturn: () => boolean
}

export function createDraftTyper(reserved: () => ReadonlySet<string>): DraftTyper {
  let held = ""
  let writing = false
  let typed = 0
  let dirty = false
  const append = (text: string) => {
    appendToDraft(text)
    typed += text.length
    dirty = true
  }
  return {
    key(evt) {
      if (evt.name === "backspace" && !evt.ctrl && !evt.meta) {
        if (held) held = held.slice(0, -1)
        else if (typed > 0) {
          trimDraft(1)
          typed--
          if (typed === 0) dirty = false
        }
        return
      }
      const seq = printable(evt)
      if (!seq) {
        held = ""
        writing = false
        // Return keeps the flag for claimReturn (the binding may run after this handler).
        if (evt.name !== "return" && evt.name !== "enter") dirty = false
        return
      }
      if (reserved().has(seq.toLowerCase())) {
        if (!this.claim(seq)) held += seq
        return
      }
      if (seq !== " ") writing = true
      append(held + seq)
      held = ""
    },
    // A prompt binding for a printable key asks first: true means the key was text and the binding skips.
    claim(seq) {
      if (!writing) {
        held += seq
        return false
      }
      append(held + seq)
      held = ""
      return true
    },
    claimReturn() {
      const was = dirty
      dirty = false
      held = ""
      writing = false
      return was
    },
  }
}

let current: DraftTyper | undefined

export function claimDraftKey(seq: string) {
  return current?.claim(seq) ?? false
}

// Hordecode-own: a digit only moves the question cursor; Enter answers. A digit that
// starts typed-ahead text ("2 files") is held and flushed into the draft like a letter, so it can
// never pick an answer (for the spend question: never raise the cap).
export function questionDigit(
  seq: string,
  index: number,
  act: { claim: (seq: string) => boolean; move: (index: number) => void; pick?: (index: number) => void },
) {
  if (act.claim(seq)) return
  act.move(index)
}

// Hordecode-own: Enter right after typed-ahead text ends the text, it does not answer.
export function claimDraftReturn() {
  return current?.claimReturn() ?? false
}

export function useDialogDraft(input: { active: () => boolean; reserved: () => ReadonlySet<string> }) {
  const typer = createDraftTyper(input.reserved)
  const own: DraftTyper = {
    key: (evt) => input.active() && typer.key(evt),
    claim: (seq) => input.active() && typer.claim(seq),
    claimReturn: () => input.active() && typer.claimReturn(),
  }
  current = own
  onCleanup(() => {
    if (current === own) current = undefined
  })
  useKeyboard((evt) => own.key(evt))
}
