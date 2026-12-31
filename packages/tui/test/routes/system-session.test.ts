import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { childSidebarToast, systemSessionNote } from "../../src/routes/session/system-session"

const ROUTE = readFileSync(join(import.meta.dir, "..", "..", "src", "routes", "session", "index.tsx"), "utf8")

describe("curator sessions are read-only in the TUI", () => {
  test("dream and distill get a note instead of a composer", () => {
    expect(systemSessionNote("dream")).toContain("Auto dream session: read-only")
    expect(systemSessionNote("distill")).toContain("Auto distill session: read-only")
    expect(systemSessionNote("checkpoint-writer")).toContain("read-only")
  })
  test("conversation agents keep the composer", () => {
    expect(systemSessionNote("build")).toBeUndefined()
    expect(systemSessionNote(undefined)).toBeUndefined()
  })
  test("the note names the real keys that leave the view", () => {
    const note = systemSessionNote("dream", { newSession: "ctrl+x n", sessionList: "ctrl+x l", palette: "ctrl+p" })
    expect(note).toContain("Leave with ctrl+x n new session, ctrl+x l sessions, ctrl+p or / commands.")
  })
  test("the note still says how to leave when no key is bound", () => {
    expect(systemSessionNote("distill")).toContain("Leave with / commands.")
  })
  test("route passes the keymap shortcuts and binds / to the palette while read-only", () => {
    expect(ROUTE).toContain('useCommandShortcut("session.new")')
    expect(ROUTE).toContain('useCommandShortcut("session.list")')
    expect(ROUTE).toMatch(/enabled: \(\) => !!curator\(\),\s*bindings: \[\{ key: "\/",[^\]]*cmd: "command.palette.show"/)
  })
})

describe("child session sidebar", () => {
  test("toast names the parent key", () => {
    expect(childSidebarToast("up")).toBe("Sidebar is hidden in subagent sessions; return to the parent with up.")
    expect(childSidebarToast()).toBe("Sidebar is hidden in subagent sessions; return to the parent.")
  })
  test("toggle glyph is not drawn and the toggle command toasts in a child session", () => {
    expect(ROUTE).toContain("<Show when={!session()?.parentID && (wide() || sidebarVisible())}>")
    expect(ROUTE).toMatch(/if \(session\(\)\?\.parentID\) \{\s*toast\.show\(\{ message: childSidebarToast\(parentShortcut\(\)\)/)
  })
})
