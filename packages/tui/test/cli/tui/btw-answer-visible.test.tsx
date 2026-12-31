/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup, onMount } from "solid-js"
import { tmpdir } from "../../fixture/fixture"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { TestTuiContexts } from "../../fixture/tui-environment"
import {
  askSideQuestion,
  BTW_NO_SESSION,
  btwHandoffText,
  isBtwQuestionRefused,
  matchBtwInput,
  type SideQuestionClient,
} from "../../../src/component/btw"
import { useDialog, type DialogContext } from "../../../src/ui/dialog"

async function waitFor(frame: () => string, needle: string, timeout = 3000) {
  const start = Date.now()
  while (!frame().includes(needle)) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${JSON.stringify(needle)}`)
    await Bun.sleep(20)
  }
}

async function mount(input: { root: string; run: (dialog: DialogContext) => void }) {
  const state = path.join(input.root, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")

  const [
    { DialogProvider },
    { KVProvider },
    { LanguageProvider },
    { ThemeProvider },
    { TuiConfigProvider },
    { ToastProvider },
    { OpencodeKeymapProvider, registerOpencodeKeymap },
  ] = await Promise.all([
    import("../../../src/ui/dialog"),
    import("../../../src/context/kv"),
    import("../../../src/context/language"),
    import("../../../src/context/theme"),
    import("../../../src/config"),
    import("../../../src/ui/toast"),
    import("../../../src/keymap"),
  ])

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const resolvedConfig = createTuiResolvedConfig({ keybinds: {}, leader_timeout: 1000 })
    const off = registerOpencodeKeymap(keymap, renderer, resolvedConfig)
    onCleanup(off)

    function Start() {
      const dialog = useDialog()
      onMount(() => input.run(dialog))
      return <text>btw harness</text>
    }

    return (
      <TestTuiContexts
        directory={input.root}
        paths={{ home: input.root, state, worktree: input.root }}
      >
        <OpencodeKeymapProvider keymap={keymap}>
          <TuiConfigProvider config={resolvedConfig}>
            <KVProvider>
              <LanguageProvider>
                <ThemeProvider mode="dark">
                  <ToastProvider>
                    <DialogProvider>
                      <Start />
                    </DialogProvider>
                  </ToastProvider>
                </ThemeProvider>
              </LanguageProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { kittyKeyboard: true, width: 100, height: 30 })
  const frame = () => app.captureCharFrame()
  return {
    app,
    frame,
    async cleanup() {
      app.renderer.destroy()
    },
  }
}

const client = (calls: string[]): SideQuestionClient => ({
  session: {
    ask: async (input) => {
      calls.push(input.question)
      return { data: { answer: "SIDE-ANSWER-42" } }
    },
  },
})

test("inline /btw answer is shown in a dialog", async () => {
  await using tmp = await tmpdir()
  const calls: string[] = []
  const mounted = await mount({
    root: tmp.path,
    run: (dialog) =>
      void askSideQuestion({
        dialog,
        client: client(calls),
        sessionID: "ses_test",
        question: "why does it fail?",
        model: { providerID: "test", modelID: "test-model" },
      }),
  })
  try {
    await waitFor(mounted.frame, "SIDE-ANSWER-42")
    expect(calls).toEqual(["why does it fail?"])
  } finally {
    await mounted.cleanup()
  }
})

test("bare /btw before a session explains that a conversation is required", async () => {
  await using tmp = await tmpdir()
  const calls: string[] = []
  const mounted = await mount({
    root: tmp.path,
    run: (dialog) =>
      void askSideQuestion({
        dialog,
        client: client(calls),
        sessionID: undefined,
        question: "anything",
      }),
  })
  try {
    await waitFor(mounted.frame, "Start a conversation before asking a side question.")
    expect(mounted.frame()).toContain(BTW_NO_SESSION)
    expect(calls).toEqual([])
  } finally {
    await mounted.cleanup()
  }
})

test("matchBtwInput accepts only the bare token or an argument-bearing form", () => {
  expect(matchBtwInput("/btw")).toEqual({ question: "" })
  expect(matchBtwInput("/btw   why?")).toEqual({ question: "why?" })
  expect(matchBtwInput("/btw\nwhy?")).toEqual({ question: "why?" })
  expect(matchBtwInput("/btwfoo")).toBeUndefined()
  expect(matchBtwInput("btw why?")).toBeUndefined()
  expect(matchBtwInput("/compact")).toBeUndefined()
})

test("empty text and the bare /btw token are refused", () => {
  expect(isBtwQuestionRefused("")).toBe(true)
  expect(isBtwQuestionRefused("   ")).toBe(true)
  expect(isBtwQuestionRefused("/btw")).toBe(true)
  expect(isBtwQuestionRefused(" /btw ")).toBe(true)
  expect(isBtwQuestionRefused("/btw why?")).toBe(false)
})

test("inline /btw /btw asks for a real question instead of sending the token", async () => {
  await using tmp = await tmpdir()
  const calls: string[] = []
  const mounted = await mount({
    root: tmp.path,
    run: (dialog) =>
      void askSideQuestion({
        dialog,
        client: client(calls),
        sessionID: "ses_test",
        question: "/btw",
      }),
  })
  try {
    await waitFor(mounted.frame, "Ask a side question...")
    expect(calls).toEqual([])
  } finally {
    await mounted.cleanup()
  }
})

// 11q: a side answer can be taken back to the session; it is offered, never sent.
test("with a handoff target the answer dialog offers Use In Prompt", async () => {
  await using tmp = await tmpdir()
  const calls: string[] = []
  const mounted = await mount({
    root: tmp.path,
    run: (dialog) =>
      void askSideQuestion({
        dialog,
        client: client(calls),
        sessionID: "ses_test",
        question: "plan the fix",
        onHandoff: () => {},
      }),
  })
  try {
    await waitFor(mounted.frame, "SIDE-ANSWER-42")
    await waitFor(mounted.frame, "Use In Prompt")
    expect(mounted.frame()).toContain("Close")
  } finally {
    await mounted.cleanup()
  }
})

test("handoff text carries the question and the answer", () => {
  const text = btwHandoffText("why?", "because")
  expect(text).toContain("why?")
  expect(text).toContain("because")
})
