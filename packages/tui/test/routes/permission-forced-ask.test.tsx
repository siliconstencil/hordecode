/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup } from "solid-js"
import { mkdir } from "node:fs/promises"
import type { PermissionRequest } from "@opencode-ai/sdk/v2"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createFetch } from "../fixture/tui-sdk"
import { PermissionPrompt } from "../../src/routes/session/permission"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { ArgsProvider } from "../../src/context/args"
import { ExitProvider } from "../../src/context/exit"
import { SDKProvider } from "../../src/context/sdk"
import { ProjectProvider } from "../../src/context/project"
import { SyncProvider } from "../../src/context/sync"
import { PathFormatterProvider } from "../../src/context/path-format"
import { KVProvider } from "../../src/context/kv"
import { TuiConfigProvider } from "../../src/config"
import { ThemeProvider } from "../../src/context/theme"
import { LanguageProvider } from "../../src/context/language"
import { ToastProvider } from "../../src/ui/toast"

const directory = "/home/hank/Desktop/developer/build-worktrees/tmp/p13-test"

function request(permission: string, metadata: Record<string, unknown>): PermissionRequest {
  return {
    id: `per_${permission}`,
    sessionID: "ses_permission",
    permission,
    patterns: [],
    always: [],
    metadata,
    forced: true,
  } as unknown as PermissionRequest
}

async function mountPermission(permission: string, metadata: Record<string, unknown>, width = 120, height = 30) {
  await mkdir(directory + "/home", { recursive: true })
  await mkdir(directory + "/state", { recursive: true })
  await Bun.write(directory + "/state/kv.json", "{}")
  const { fetch } = createFetch()
  const target = request(permission, metadata)
  const app = await testRender(
    () => {
      const renderer = useRenderer()
      const keymap = createDefaultOpenTuiKeymap(renderer)
      const config = createTuiResolvedConfig({ keybinds: { app_exit: "ctrl+c" } })
      const off = registerOpencodeKeymap(keymap, renderer, config)
      onCleanup(off)
      return (
        <TestTuiContexts directory={directory} paths={{ home: directory + "/home", state: directory + "/state", worktree: directory }}>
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
                          <PathFormatterProvider path={directory}>
                            <ThemeProvider mode="dark">
                              <LanguageProvider>
                                <ToastProvider>
                                  <PermissionPrompt request={target} directory={directory} />
                                </ToastProvider>
                              </LanguageProvider>
                            </ThemeProvider>
                          </PathFormatterProvider>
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
    },
    { width, height },
  )
  try {
    const deadline = Date.now() + 3000
    while (!app.captureCharFrame().includes("Permission required")) {
      if (Date.now() > deadline) throw new Error("permission dialog did not render")
      await app.renderOnce()
      await Bun.sleep(10)
    }
  } catch (error) {
    app.renderer.destroy()
    throw error
  }
  return app
}

test("memory_forget dialog shows id, path, scope, type, bytes and mode", async () => {
  const app = await mountPermission("memory_forget", {
    id: 42,
    mode: "archive",
    scope: "projects",
    scope_id: "dir-x",
    type: "fact",
    path: "/home/hank/.local/share/hordecode/memory/projects/dir-x/note.md",
    bytes: 1234,
    reason: "keep audit",
  })
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Forget memory #42")
    expect(frame).toContain("Path:")
    expect(frame).toContain("projects/dir-x/note.md")
    expect(frame).toContain("note.md")
    expect(frame).toContain("Id: 42")
    expect(frame).toContain("Scope: projects")
    expect(frame).toContain("Scope ID: dir-x")
    expect(frame).toContain("Type: fact")
    expect(frame).toContain("Bytes: 1234")
    expect(frame).toContain("Mode: archive")
    expect(frame).toContain("Reason: keep audit")
  } finally {
    app.renderer.destroy()
  }
})

test("memory_forget path stays readable at 80 columns", async () => {
  const app = await mountPermission(
    "memory_forget",
    {
      id: 42,
      mode: "archive",
      scope: "projects",
      scope_id: "dir-x",
      type: "fact",
      path: "/home/hank/.local/share/hordecode/memory/projects/dir-x/p13-live-note.md",
      bytes: 1234,
    },
    80,
  )
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Path:")
    expect(frame).toContain("projects/dir-x/p13-live-note.md")
    expect(frame).toContain("File: p13-live-note.md")
  } finally {
    app.renderer.destroy()
  }
})

test("project UUID path and reason fit an 80x24 dialog", async () => {
  const app = await mountPermission(
    "memory_forget",
    {
      id: 7,
      mode: "archive",
      scope: "projects",
      scope_id: "01234567-89ab-cdef-0123-456789abcdef",
      type: "decision",
      path: "/home/hank/.local/share/hordecode/memory/projects/01234567-89ab-cdef-0123-456789abcdef/p13-uuid-note.md",
      bytes: 64,
      reason: "keep this row for audit until 2026-12-31",
    },
    80,
    24,
  )
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Path:")
    expect(frame).toContain("01234567-89ab-cdef-0123-456789abcdef")
    expect(frame).toContain("p13-uuid-note.md")
    expect(frame).toContain("Reason:")
    expect(frame).toContain("keep this row")
  } finally {
    app.renderer.destroy()
  }
})

test("bash_delete dialog shows the command and deletion paths from ask metadata", async () => {
  const app = await mountPermission("bash_delete", {
    command: "rm -rf /home/hank/Desktop/developer/build-worktrees/tmp/p13-delete",
    deletes: ["rm -rf /home/hank/Desktop/developer/build-worktrees/tmp/p13-delete"],
  })
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("$ rm -rf")
    expect(frame).toContain("p13-delete")
    expect(frame).toContain("Removes")
    expect(frame).toContain("- rm -rf")
  } finally {
    app.renderer.destroy()
  }
})

test("unknown permission fallback shows available request metadata", async () => {
  const app = await mountPermission("peer_send", { target: "worker-3", reason: "handoff" })
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("peer_send")
    expect(frame).toContain("target: worker-3")
    expect(frame).toContain("reason: handoff")
  } finally {
    app.renderer.destroy()
  }
})
