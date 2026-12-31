/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { onCleanup, onMount } from "solid-js"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createFetch } from "../fixture/tui-sdk"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { ArgsProvider } from "../../src/context/args"
import { ExitProvider } from "../../src/context/exit"
import { SDKProvider } from "../../src/context/sdk"
import { ProjectProvider } from "../../src/context/project"
import { SyncProvider } from "../../src/context/sync"
import { KVProvider } from "../../src/context/kv"
import { TuiConfigProvider } from "../../src/config"
import { ThemeProvider } from "../../src/context/theme"
import { LanguageProvider } from "../../src/context/language"
import { ToastProvider } from "../../src/ui/toast"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { DialogProvider as ConnectProviderDialog } from "../../src/component/dialog-provider"

const directory = path.join(os.tmpdir(), "dialog-provider-esc-test")

async function waitFor(app: Awaited<ReturnType<typeof testRender>>, check: () => boolean, label: string) {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}:\n${app.captureCharFrame()}`)
    await app.renderOnce()
    await Bun.sleep(10)
  }
}

async function mountConnect() {
  await mkdir(directory + "/home", { recursive: true })
  await mkdir(directory + "/state", { recursive: true })
  await Bun.write(directory + "/state/kv.json", "{}")
  const { fetch } = createFetch((url) => {
    if (url.pathname === "/provider") {
      return Response.json({
        all: [{ id: "openai", name: "OpenAI", models: {} }],
        default: {},
        connected: [],
      })
    }
    if (url.pathname === "/provider/auth") {
      return Response.json({
        openai: [
          { type: "oauth", label: "ChatGPT Plus/Pro" },
          { type: "api", label: "API key" },
        ],
      })
    }
    return undefined
  })

  function Open() {
    const dialog = useDialog()
    onMount(() => dialog.replace(() => <ConnectProviderDialog />))
    return <box />
  }

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({})
    const off = registerOpencodeKeymap(keymap, renderer, config)
    onCleanup(off)
    return (
      <TestTuiContexts
        directory={directory}
        paths={{ home: directory + "/home", state: directory + "/state", worktree: directory }}
      >
        <SDKProvider
          url="http://test"
          directory={directory}
          fetch={fetch}
          events={{ subscribe: async () => () => {} }}
        >
          <ProjectProvider>
            <ArgsProvider>
              <ExitProvider exit={() => {}}>
                <SyncProvider>
                  <KVProvider>
                    <TuiConfigProvider config={config}>
                      <OpencodeKeymapProvider keymap={keymap}>
                        <ThemeProvider mode="dark">
                          <LanguageProvider>
                            <ToastProvider>
                              <DialogProvider>
                                <Open />
                              </DialogProvider>
                            </ToastProvider>
                          </LanguageProvider>
                        </ThemeProvider>
                      </OpencodeKeymapProvider>
                    </TuiConfigProvider>
                  </KVProvider>
                </SyncProvider>
              </ExitProvider>
            </ArgsProvider>
          </ProjectProvider>
        </SDKProvider>
      </TestTuiContexts>
    )
  }

  return testRender(() => <Harness />, { width: 100, height: 30 })
}

test("Esc on the auth method step returns to the provider list", async () => {
  const app = await mountConnect()
  try {
    await waitFor(app, () => app.captureCharFrame().includes("Connect a provider"), "provider list")
    app.mockInput.pressEnter()
    await waitFor(app, () => app.captureCharFrame().includes("Select auth method"), "auth method list")

    app.mockInput.pressKey("\x1b")
    await waitFor(app, () => app.captureCharFrame().includes("Connect a provider"), "provider list after Esc")
    expect(app.captureCharFrame()).not.toContain("Select auth method")
  } finally {
    app.renderer.destroy()
  }
})

test("Esc on the API key step returns to the auth method list", async () => {
  const app = await mountConnect()
  try {
    await waitFor(app, () => app.captureCharFrame().includes("Connect a provider"), "provider list")
    app.mockInput.pressEnter()
    await waitFor(app, () => app.captureCharFrame().includes("Select auth method"), "auth method list")
    app.mockInput.pressArrow("down")
    app.mockInput.pressEnter()
    await waitFor(
      app,
      () => !app.captureCharFrame().includes("Select auth method") && app.captureCharFrame().includes("API key"),
      "API key prompt",
    )

    app.mockInput.pressKey("\x1b")
    await waitFor(app, () => app.captureCharFrame().includes("Select auth method"), "auth method list after Esc")
  } finally {
    app.renderer.destroy()
  }
})
