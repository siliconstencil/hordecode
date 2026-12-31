/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup } from "solid-js"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"
import { taskDetailLines, type TaskDetail } from "../../src/component/dialog-task-detail"
import { taskRowTarget } from "../../src/routes/session"

async function wait(fn: () => boolean, timeout = 2000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

describe("task row target (no dead clicks)", () => {
  const base = { childSessionID: undefined, retrying: false, metadataID: undefined, inputID: undefined }
  test("a task-board action with a task id opens the task", () => {
    expect(taskRowTarget({ ...base, action: "done", inputID: "T3" })).toBe("task")
    expect(taskRowTarget({ ...base, action: "create", metadataID: "T4" })).toBe("task")
  })
  test("a task-board row with nothing to open has no target, so it does not highlight", () => {
    expect(taskRowTarget({ ...base, action: "list" })).toBeUndefined()
    expect(taskRowTarget({ ...base, action: "create" })).toBeUndefined()
  })
  test("a subagent row keeps upstream navigation to its child session", () => {
    expect(taskRowTarget({ ...base, action: undefined, childSessionID: "ses_child" })).toBe("child")
    expect(taskRowTarget({ ...base, action: undefined, retrying: true })).toBe("retry")
    expect(taskRowTarget({ ...base, action: undefined })).toBeUndefined()
  })
})

describe("task detail lines", () => {
  test("lists only the fields the task carries", () => {
    const lines = taskDetailLines({ id: "T3", status: "done", summary: "count files", owner: null })
    expect(lines).toEqual([
      ["ID", "T3"],
      ["Summary", "count files"],
      ["Status", "done"],
    ])
    const full = taskDetailLines({ id: "T1", status: "in_progress", owner: "general-1", created_at: 1, last_event_at: 2, ended_at: 3 })
    expect(full.map(([label]) => label)).toEqual(["ID", "Status", "Owner", "Created", "Last event", "Ended"])
  })
})

async function mountDialog(root: string, task: TaskDetail, owner?: { label: string; open: () => void }) {
  const state = path.join(root, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  const [
    { DialogProvider, useDialog },
    { DialogTaskDetail },
    { KVProvider },
    { LanguageProvider },
    { ThemeProvider },
    { TuiConfigProvider },
    { ToastProvider },
    { OpencodeKeymapProvider, registerOpencodeKeymap },
  ] = await Promise.all([
    import("../../src/ui/dialog"),
    import("../../src/component/dialog-task-detail"),
    import("../../src/context/kv"),
    import("../../src/context/language"),
    import("../../src/context/theme"),
    import("../../src/config"),
    import("../../src/ui/toast"),
    import("../../src/keymap"),
  ])
  function Open() {
    const dialog = useDialog()
    DialogTaskDetail.show(dialog, task, owner)
    return <box />
  }
  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({})
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts directory={root} paths={{ home: root, state, worktree: root }}>
        <OpencodeKeymapProvider keymap={keymap}>
          <TuiConfigProvider config={config}>
            <KVProvider>
              <LanguageProvider>
                <ThemeProvider mode="dark">
                  <ToastProvider>
                    <DialogProvider>
                      <Open />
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
  return testRender(() => <Harness />, { width: 80, height: 24, kittyKeyboard: true })
}

describe("task detail dialog", () => {
  test("shows the task and Enter opens the owner session", async () => {
    await using tmp = await tmpdir()
    const opened: string[] = []
    const app = await mountDialog(
      tmp.path,
      { id: "T3", status: "done", summary: "count files", owner: "general-1" },
      { label: "general session", open: () => opened.push("general-1") },
    )
    try {
      await wait(() => {
        void app.renderOnce()
        const frame = app.captureCharFrame()
        return frame.includes("Task T3") && frame.includes("count files") && frame.includes("enter open general session")
      })
      app.mockInput.pressEnter()
      await wait(() => opened.length === 1)
      expect(opened).toEqual(["general-1"])
    } finally {
      app.renderer.destroy()
    }
  })

  test("without an owner session it offers no open action", async () => {
    await using tmp = await tmpdir()
    const app = await mountDialog(tmp.path, { id: "T5", status: "open", summary: "plan" })
    try {
      await wait(() => {
        void app.renderOnce()
        return app.captureCharFrame().includes("Task T5")
      })
      expect(app.captureCharFrame()).not.toContain("enter open")
    } finally {
      app.renderer.destroy()
    }
  })
})
