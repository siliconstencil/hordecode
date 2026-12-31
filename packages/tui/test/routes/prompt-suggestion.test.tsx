/** @jsxImportSource @opentui/solid */
import { createBindingLookup } from "@opentui/keymap/extras"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { TextareaRenderable } from "@opentui/core"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { createSignal, onCleanup } from "solid-js"
import { TuiKeybind } from "../../src/config/keybind"
import { OPENCODE_BASE_MODE, OpencodeKeymapProvider, registerOpencodeKeymap, useBindings } from "../../src/keymap"
import {
  canRequestPromptSuggestion,
  canRequestReopenPromptSuggestion,
  promptSuggestionEnabled,
  shouldAcceptPromptSuggestion,
} from "../../src/component/prompt"

function createResolvedKeymapConfig(input: TuiKeybind.KeybindOverrides = {}) {
  const keybinds = TuiKeybind.parse(input)
  return {
    keybinds: createBindingLookup(TuiKeybind.toBindingConfig(keybinds), {
      commandMap: TuiKeybind.CommandMap,
      bindingDefaults: TuiKeybind.bindingDefaults(),
    }),
    leader_timeout: 2000,
  }
}

type Config = ReturnType<typeof createResolvedKeymapConfig>
type Counters = { accept: number; child: number }

// Replicates the prompt's suggestion layer registration with its gating predicate
// and the session route's child-cycle layer at the default priority.
function PromptSuggestionLayer(props: {
  config: Config
  counters: Counters
  suggestion: () => boolean
  autocomplete: () => boolean
  disabled: () => boolean
  onInput?: () => void
}) {
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable | undefined>()
  const [version, setVersion] = createSignal(0)

  useBindings(() => ({
    target: inputTarget,
    mode: OPENCODE_BASE_MODE,
    priority: 1,
    enabled: (() => {
      version()
      return shouldAcceptPromptSuggestion({
        suggestion: props.suggestion() ? "run the tests" : "",
        text: inputTarget()?.plainText ?? "",
        cursorOffset: inputTarget()?.cursorOffset ?? -1,
        mode: "normal",
        autocomplete: props.autocomplete(),
        disabled: props.disabled(),
      })
    })(),
    commands: [
      {
        name: "prompt.suggestion.accept",
        title: "Accept suggested prompt",
        hidden: true,
        run: () => {
          props.counters.accept++
          const input = inputTarget()
          if (!input) return
          input.setText("run the tests")
          input.gotoBufferEnd()
        },
      },
    ],
    bindings: props.config.keybinds.get("prompt.suggestion.accept"),
  }))

  onCleanup(() => setInputTarget(undefined))

  return (
    <textarea
      onContentChange={() => {
        setVersion((value) => value + 1)
        if (inputTarget()?.plainText) props.onInput?.()
      }}
      onCursorChange={() => setVersion((value) => value + 1)}
      ref={(r: TextareaRenderable) => {
        setInputTarget(r)
        r.focus()
      }}
    />
  )
}

function Harness(props: {
  counters: Counters
  suggestion: () => boolean
  autocomplete: () => boolean
  disabled: () => boolean
  child: () => boolean
  onInput?: () => void
}) {
  const renderer = useRenderer()
  const keymap = createDefaultOpenTuiKeymap(renderer)
  const config = createResolvedKeymapConfig()
  const offKeymap = registerOpencodeKeymap(keymap, renderer, config)
  const offChild = keymap.registerLayer({
    mode: OPENCODE_BASE_MODE,
    enabled: () => props.child(),
    commands: [
      {
        name: "session.child.next",
        title: "Next child session",
        run: () => {
          props.counters.child++
        },
      },
    ],
    bindings: config.keybinds.gather("session", ["session.child.next"]),
  })
  onCleanup(() => {
    offChild()
    offKeymap()
  })

  return (
    <OpencodeKeymapProvider keymap={keymap}>
      <PromptSuggestionLayer
        config={config}
        counters={props.counters}
        suggestion={props.suggestion}
        autocomplete={props.autocomplete}
        disabled={props.disabled}
        onInput={props.onInput}
      />
    </OpencodeKeymapProvider>
  )
}

function inputOf(app: Awaited<ReturnType<typeof testRender>>) {
  return app.renderer.currentFocusedEditor as TextareaRenderable
}

test("right accepts a visible suggestion on an empty input and never triggers child cycle", async () => {
  const counters: Counters = { accept: 0, child: 0 }
  const [suggestion, setSuggestion] = createSignal(true)
  const app = await testRender(() => (
    <Harness
      counters={counters}
      suggestion={suggestion}
      autocomplete={() => false}
      disabled={() => false}
      child={() => true}
    />
  ))
  try {
    await Bun.sleep(20)
    app.mockInput.pressArrow("right")
    expect(counters).toEqual({ accept: 1, child: 0 })
    expect(inputOf(app).plainText).toBe("run the tests")
    expect(inputOf(app).cursorOffset).toBe("run the tests".length)

    setSuggestion(false)
    await Bun.sleep(20)
    app.mockInput.pressArrow("right")
    expect(counters).toEqual({ accept: 1, child: 1 })
  } finally {
    app.renderer.destroy()
  }
})

test("right keeps moving the cursor when no suggestion is shown", async () => {
  const counters: Counters = { accept: 0, child: 0 }
  const app = await testRender(() => (
    <Harness
      counters={counters}
      suggestion={() => false}
      autocomplete={() => false}
      disabled={() => false}
      child={() => false}
    />
  ))
  try {
    await Bun.sleep(20)
    const input = inputOf(app)
    input.setText("ab")
    input.cursorOffset = 0
    await Bun.sleep(20)
    app.mockInput.pressArrow("right")
    expect(counters).toEqual({ accept: 0, child: 0 })
    expect(input.cursorOffset).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("right with a suggestion and the cursor mid-line moves the cursor instead of accepting", async () => {
  const counters: Counters = { accept: 0, child: 0 }
  const app = await testRender(() => (
    <Harness
      counters={counters}
      suggestion={() => true}
      autocomplete={() => false}
      disabled={() => false}
      child={() => false}
    />
  ))
  try {
    await Bun.sleep(20)
    const input = inputOf(app)
    input.setText("ab")
    input.cursorOffset = 0
    await Bun.sleep(20)
    app.mockInput.pressArrow("right")
    expect(counters).toEqual({ accept: 0, child: 0 })
    expect(input.cursorOffset).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("autocomplete, disabled input, and shell mode suppress accept", async () => {
  for (const hidden of ["autocomplete", "disabled"] as const) {
    const counters: Counters = { accept: 0, child: 0 }
    const app = await testRender(() => (
      <Harness
        counters={counters}
        suggestion={() => true}
        autocomplete={() => hidden === "autocomplete"}
        disabled={() => hidden === "disabled"}
        child={() => false}
      />
    ))
    try {
      await Bun.sleep(20)
      app.mockInput.pressArrow("right")
      expect(counters.accept).toBe(0)
    } finally {
      app.renderer.destroy()
    }
  }
})

test("typing clears the suggestion and right does not accept afterwards", async () => {
  const counters: Counters = { accept: 0, child: 0 }
  const [suggestion, setSuggestion] = createSignal(true)
  const app = await testRender(() => (
    <Harness
      counters={counters}
      suggestion={suggestion}
      autocomplete={() => false}
      disabled={() => false}
      child={() => false}
      onInput={() => setSuggestion(false)}
    />
  ))
  try {
    await Bun.sleep(20)
    await app.mockInput.typeText("hello")
    await Bun.sleep(20)
    expect(suggestion()).toBe(false)
    app.mockInput.pressArrow("right")
    expect(counters.accept).toBe(0)
  } finally {
    app.renderer.destroy()
  }
})

test("suggestion gating helpers", () => {
  expect(promptSuggestionEnabled(undefined)).toBe(true)
  expect(promptSuggestionEnabled({ experimental: {} })).toBe(true)
  expect(promptSuggestionEnabled({ experimental: { predict_next_prompt: true } })).toBe(true)
  expect(promptSuggestionEnabled({ experimental: { predict_next_prompt: false } })).toBe(false)

  const canRequest = {
    enabled: true,
    eligible: true,
    previousStatus: "busy",
    status: "idle",
    hasText: false,
  }
  expect(canRequestPromptSuggestion(canRequest)).toBe(true)
  expect(canRequestPromptSuggestion({ ...canRequest, previousStatus: "idle" })).toBe(false)
  expect(canRequestPromptSuggestion({ ...canRequest, status: "busy" })).toBe(false)
  expect(canRequestPromptSuggestion({ ...canRequest, hasText: true })).toBe(false)
  expect(canRequestPromptSuggestion({ ...canRequest, enabled: false })).toBe(false)
  expect(canRequestPromptSuggestion({ ...canRequest, eligible: false })).toBe(false)

  const reopen = {
    enabled: true,
    eligible: true,
    status: "idle",
    hasText: false,
    finishedLastTurn: true,
  }
  expect(canRequestReopenPromptSuggestion(reopen)).toBe(true)
  expect(canRequestReopenPromptSuggestion({ ...reopen, enabled: false })).toBe(false)
  expect(canRequestReopenPromptSuggestion({ ...reopen, eligible: false })).toBe(false)
  expect(canRequestReopenPromptSuggestion({ ...reopen, status: "busy" })).toBe(false)
  expect(canRequestReopenPromptSuggestion({ ...reopen, hasText: true })).toBe(false)
  expect(canRequestReopenPromptSuggestion({ ...reopen, finishedLastTurn: false })).toBe(false)

  const accepts = {
    suggestion: "run the tests",
    text: "",
    cursorOffset: 0,
    mode: "normal",
    autocomplete: false,
    disabled: false,
  }
  expect(shouldAcceptPromptSuggestion(accepts)).toBe(true)
  expect(shouldAcceptPromptSuggestion({ ...accepts, suggestion: "" })).toBe(false)
  expect(shouldAcceptPromptSuggestion({ ...accepts, text: "ab", cursorOffset: 1 })).toBe(false)
  expect(shouldAcceptPromptSuggestion({ ...accepts, autocomplete: true })).toBe(false)
  expect(shouldAcceptPromptSuggestion({ ...accepts, disabled: true })).toBe(false)
  expect(shouldAcceptPromptSuggestion({ ...accepts, mode: "shell" })).toBe(false)
})

test("the prompt component wires the accept layer and never submits on accept", () => {
  const source = readFileSync(join(import.meta.dir, "..", "..", "src", "component", "prompt", "index.tsx"), "utf-8")
  expect(source).toContain('tuiConfig.keybinds.get("prompt.suggestion.accept")')
  expect(source).toContain('name: "prompt.suggestion.accept"')
  expect(source).toContain("priority: 1")
  expect(source).toContain("shouldAcceptPromptSuggestion(")
  expect(source).toContain("canRequestPromptSuggestion(")
  expect(source).toContain("canRequestReopenPromptSuggestion(")
  expect(source).toContain("sdk.client.session.predict(")
  const start = source.indexOf("function acceptSuggestion")
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, start + 500)
  expect(block).not.toContain("submit(")
  expect(block).not.toContain("sdk.client.session.prompt")
})
