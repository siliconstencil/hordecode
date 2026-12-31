/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { createSignal, onCleanup } from "solid-js"
import { mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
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

const directory = path.join(os.tmpdir(), "p13-test")

function request(permission: string, metadata: Record<string, unknown>, patterns: string[] = []): PermissionRequest {
  return {
    id: `per_${permission}`,
    sessionID: "ses_permission",
    permission,
    patterns,
    always: [],
    metadata,
    forced: true,
  } as unknown as PermissionRequest
}

async function mountPermission(permission: string, metadata: Record<string, unknown>, width = 120, height = 30, patterns: string[] = [], replies: string[] = []) {
  await mkdir(directory + "/home", { recursive: true })
  await mkdir(directory + "/state", { recursive: true })
  await Bun.write(directory + "/state/kv.json", "{}")
  const { fetch } = createFetch((url, req) => {
    if (!url.pathname.endsWith("/reply")) return undefined
    return req.json().then((body: { reply: string }) => {
      replies.push(body.reply)
      return Response.json(true)
    })
  })
  // The session screen passes the first entry of a list it builds again on every session update.
  const [pending, setPending] = createSignal([request(permission, metadata, patterns)])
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
                                  {/* At the bottom of the screen, as in a session: fullscreen is placed from there. */}
                                  <box height="100%" justifyContent="flex-end">
                                    <box flexShrink={0}>
                                      <PermissionPrompt request={pending()[0]!} directory={directory} />
                                    </box>
                                  </box>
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
  return Object.assign(app, { sessionUpdate: () => setPending((list) => [...list]), next: (value: PermissionRequest) => setPending([value]) })
}

test("a read question from a shell command names the file and the command", async () => {
  const app = await mountPermission("read", { command: "cat config/.env.local" }, 120, 30, ["config/.env.local"])
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Read config/.env.local")
    expect(frame).toContain("Command: cat config/.env.local")
  } finally {
    app.renderer.destroy()
  }
})

test("a folder question from a shell command shows the command", async () => {
  const app = await mountPermission("external_directory", { command: "ls /data/other" }, 120, 30, ["/data/other/*"])
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Access external directory /data/other")
    expect(frame).toContain("Command: ls /data/other")
  } finally {
    app.renderer.destroy()
  }
})

test("a command whose file is hidden by a variable says why it is asked and shows the command", async () => {
  const file = "/home/u/.local/share/hordecode/auth.json"
  const app = await mountPermission(
    "protected_path_unresolved",
    { filepaths: [file], command: 'cat "goals/$SID.json"' },
    120,
    30,
    [file],
  )
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("A variable hides which file this command opens")
    expect(frame).toContain(file)
    expect(frame).toContain('$ cat "goals/$SID.json"')
    expect(frame).not.toContain("protected_path_unresolved")
  } finally {
    app.renderer.destroy()
  }
})

test("the key hints are whole at 80 columns", async () => {
  const app = await mountPermission("bash", { command: "ls" }, 80, 24, ["ls"])
  try {
    expect(app.captureCharFrame()).toContain("enter confirm")
  } finally {
    app.renderer.destroy()
  }
})

test("memory_forget dialog shows id, path, scope, type, bytes and mode", async () => {
  const app = await mountPermission("memory_forget", {
    id: 42,
    mode: "archive",
    scope: "projects",
    scope_id: "dir-x",
    type: "fact",
    path: `${os.homedir()}/.local/share/hordecode/memory/projects/dir-x/note.md`,
    bytes: 1234,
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
      path: `${os.homedir()}/.local/share/hordecode/memory/projects/dir-x/p13-live-note.md`,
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
      path: `${os.homedir()}/.local/share/hordecode/memory/projects/01234567-89ab-cdef-0123-456789abcdef/p13-uuid-note.md`,
      bytes: 64,
      reason: "keep this row for audit until 2026-12-31 " + "detail ".repeat(30),
    },
    80,
    24,
  )
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Path:")
    expect(frame).toContain("01234567-89ab-cdef-0123-456789abcdef")
    expect(frame).toContain("p13-uuid-note.md")
    expect(frame).toContain("Mode: archive")
  } finally {
    app.renderer.destroy()
  }
})

test("bash_delete dialog shows the command and deletion paths from ask metadata", async () => {
  const app = await mountPermission("bash_delete", {
    command: `rm -rf ${path.join(os.tmpdir(), "p13-delete")}`,
    deletes: [`rm -rf ${path.join(os.tmpdir(), "p13-delete")}`],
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

// A long bash_delete command in the 20-row dialog rendered rows on top of each other.
const longCommand =
  "tmp=$(mktemp -d) && printf '1.4.2\\n' > \"$tmp/VERSION\" && python3 .hordecode/skills/bump-version/scripts/bump_version.py --patch --file \"$tmp/VERSION\" && cat \"$tmp/VERSION\" && python3 .hordecode/skills/bump-version/scripts/bump_version.py --minor --file \"$tmp/VERSION\" && python3 .hordecode/skills/bump-version/scripts/bump_version.py --major --file \"$tmp/VERSION\" && python3 .hordecode/skills/bump-version/scripts/bump_version.py --set 2.1.0 --file \"$tmp/VERSION\" && printf 'v1.2' > \"$tmp/VERSION\" && python3 .hordecode/skills/bump-version/scripts/bump_version.py --patch --file \"$tmp/VERSION\"; echo \"invalid_exit=$?\"; python3 .hordecode/skills/bump-version/scripts/bump_version.py --patch --file \"$tmp/MISSING\"; echo \"missing_exit=$?\"; rm -rf \"$tmp\""

// Every body row between the title and the footer must be a clean piece of the command or the Removes list.
function bodyRows(frame: string) {
  const full = "$ " + longCommand
  const lines = frame.split("\n")
  const start = lines.findIndex((l) => l.includes("Deleting shell command"))
  const rows: string[] = []
  for (const raw of lines.slice(start + 1)) {
    if (/Allow|Reject/.test(raw)) break
    const row = raw.replace(/[^\x20-\x7e]/g, " ").trim()
    if (row) rows.push(row)
  }
  const bad = rows.filter((r) => r !== "Removes" && !'- rm -rf "$tmp"'.includes(r) && !full.includes(r))
  return { rows, bad }
}

for (const [width, height] of [
  [230, 40],
  [100, 30],
] as const) {
  test(`a long bash_delete command keeps its rows apart at ${width}x${height}`, async () => {
    const app = await mountPermission("bash_delete", { command: longCommand, deletes: ['rm -rf "$tmp"'] }, width, height)
    try {
      const frame = app.captureCharFrame()
      expect(frame).toContain("$ tmp=$(mktemp -d)")
      const { rows, bad } = bodyRows(frame)
      expect(rows.length).toBeGreaterThan(1)
      expect(bad).toEqual([])
      if (width === 230) expect(rows).toContain("Removes")
    } finally {
      app.renderer.destroy()
    }
  })
}

// The text of a frame without the border, the row ends and the spaces, so a wrapped value reads as one.
const flat = (frame: string) => frame.replace(/[┃█▀▄\s]/g, "")
const command = "python3 scripts/convert.py --input data/raw/file.csv && ".repeat(16) + "echo LASTWORD"
const folders = Array.from({ length: 12 }, (_, i) => `/data/share/hordecode/memory/sessions/session-${i}-abcdefgh/*`)

const tall: [string, Record<string, unknown>, string[], string][] = [
  ["external_directory", {}, folders, "session-11-abcdefgh/*"],
  ["some_mcp_tool", { query: command }, ["*"], "echoLASTWORD"],
  ["peer_inbound", { from: "ses_a", tool: "bash", detail: { command } }, [], "echoLASTWORD"],
  ["bash_delete", { command, deletes: ["src/last-file"] }, [], "src/last-file"],
]
for (const [permission, metadata, patterns, last] of tall)
  test(`a tall ${permission} question says that more is hidden and shows all of it in fullscreen`, async () => {
    const app = await mountPermission(permission, metadata, 59, 60, patterns)
    try {
      await Bun.sleep(30)
      await app.renderOnce()
      await app.renderOnce()
      const short = app.captureCharFrame()
      expect(short).toMatch(/\d+ more lines: ↑↓ pgup pgdn or ctrl\+f/)
      expect(short).toContain("Allow once")
      expect(flat(short)).not.toContain(last)
      app.mockInput.pressKey("f", { ctrl: true })
      await Bun.sleep(30)
      await app.renderOnce()
      await app.renderOnce()
      const full = app.captureCharFrame()
      expect(flat(full)).toContain(last)
      expect(full).not.toContain("more lines")
    } finally {
      app.renderer.destroy()
    }
  })

test("a long question can be read to its end and back with the keyboard", async () => {
  const many = Array.from({ length: 60 }, (_, i) => `/data/LINE${i}./*`)
  const app = await mountPermission("external_directory", {}, 80, 24, many)
  const press = async (key: string, times: number) => {
    for (let i = 0; i < times; i++) app.mockInput.pressKey(key)
    await settle(app)
  }
  try {
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("LINE59.")
    await press("\x1b[6~", 20)
    expect(app.captureCharFrame()).toContain("LINE59.")
    await press("\x1b[5~", 20)
    expect(app.captureCharFrame()).toContain("LINE0.")
    await press("ARROW_DOWN", 2)
    expect(app.captureCharFrame()).not.toContain("LINE0.")
    expect(app.captureCharFrame()).toContain("Allow once")
  } finally {
    app.renderer.destroy()
  }
})

test("a request for many folders names their number and starts every row cleanly", async () => {
  const app = await mountPermission("external_directory", {}, 59, 60, folders)
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Access 12 external directories")
    for (const row of frame.split("\n").filter((line) => line.includes("/data"))) expect(row).toContain("- /data")
  } finally {
    app.renderer.destroy()
  }
})

test("a short question has no hint about hidden lines", async () => {
  const app = await mountPermission("external_directory", {}, 59, 60, ["/a/*"])
  try {
    await Bun.sleep(30)
    await app.renderOnce()
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("more lines")
    expect(app.captureCharFrame()).toContain("- /a/*")
  } finally {
    app.renderer.destroy()
  }
})

async function settle(app: { renderOnce: () => Promise<void> }) {
  for (let i = 0; i < 5; i++) {
    await app.renderOnce()
    await Bun.sleep(10)
  }
}

test("a session update does not move the selection back to Allow once", async () => {
  const replies: string[] = []
  const app = await mountPermission("external_directory", { filepath: "/srv/x" }, 200, 45, ["/srv/*"], replies)
  try {
    app.mockInput.pressArrow("left")
    await settle(app)
    app.sessionUpdate()
    await settle(app)
    app.mockInput.pressEnter()
    for (let i = 0; i < 50 && replies.length === 0; i++) await settle(app)
    expect(replies).toEqual(["reject"])
  } finally {
    app.renderer.destroy()
  }
})

test("session updates and the fullscreen toggle leave no scroll box behind", async () => {
  const app = await mountPermission("external_directory", { filepath: "/srv/x" }, 200, 45, ["/srv/*"])
  const boxes = () => app.renderer.listenerCount("selection")
  try {
    await settle(app)
    const start = boxes()
    for (let i = 0; i < 6; i++) {
      app.sessionUpdate()
      await settle(app)
    }
    expect(boxes()).toBe(start)
    for (let i = 0; i < 6; i++) {
      app.mockInput.pressKey("f", { ctrl: true })
      await settle(app)
    }
    expect(boxes()).toBe(start)
  } finally {
    app.renderer.destroy()
  }
})

test("a new request never opens on the Always allow page of the one before", async () => {
  const app = await mountPermission("external_directory", { filepath: "/srv/x" }, 200, 45, ["/srv/*"])
  const open = (id: string, folder: string) =>
    ({ ...request("external_directory", { filepath: folder }, [folder + "/*"]), id, forced: false, always: [folder + "/*"] }) as PermissionRequest
  try {
    app.next(open("per_first", "/srv"))
    await settle(app)
    app.mockInput.pressArrow("right")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("until Hordecode is restarted")
    app.next(open("per_second", "/etc"))
    await settle(app)
    expect(app.captureCharFrame()).toContain("Permission required")
    expect(app.captureCharFrame()).not.toContain("until Hordecode is restarted")
  } finally {
    app.renderer.destroy()
  }
})
