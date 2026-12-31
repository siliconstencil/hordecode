import { describe, expect, test } from "bun:test"
import {
  SESSION_MEMORY_DIR_MARKER,
  buildMemoryPathsReminderText,
  memoryPathsReminderTarget,
} from "../../src/session/reminders"

const dir = "/scratch/home/memory/sessions/ses_test"
const projectMemoryFile = "/scratch/home/memory/projects/key/MEMORY.md"

function user(id: string, parts: any[] = []) {
  return { info: { id, role: "user", sessionID: "ses_test" }, parts } as any
}
function assistant(id: string) {
  return { info: { id, role: "assistant", sessionID: "ses_test", summary: false }, parts: [] } as any
}

describe("memory paths reminder", () => {
  test("names the real project and session paths", () => {
    const text = buildMemoryPathsReminderText({ projectMemoryFile, sessionDir: dir })
    expect(text).toContain(projectMemoryFile)
    expect(text).toContain(`${SESSION_MEMORY_DIR_MARKER} ${dir}/`)
  })

  test("states the real state of the project file", () => {
    const missingRo = buildMemoryPathsReminderText({
      projectMemoryFile,
      sessionDir: dir,
      projectMemoryExists: false,
      writable: false,
    })
    expect(missingRo).not.toContain(projectMemoryFile)
    expect(missingRo).toContain("none exists")
    const missingRw = buildMemoryPathsReminderText({
      projectMemoryFile,
      sessionDir: dir,
      projectMemoryExists: false,
      writable: true,
    })
    expect(missingRw).toContain(`${projectMemoryFile} (not created yet)`)
    expect(buildMemoryPathsReminderText({ projectMemoryFile, sessionDir: dir, projectMemoryExists: true })).toContain(
      `- Project memory: ${projectMemoryFile}\n`,
    )
  })

  test("fires on the newest unsent user message", () => {
    const msgs = [user("u1"), assistant("a1"), user("u2")]
    expect(String(memoryPathsReminderTarget({ messages: msgs, sessionID: "ses_test", dir })?.info.id)).toBe("u2")
  })

  test("dedupes when a user part already carries the marker", () => {
    const msgs = [user("u1", [{ type: "text", synthetic: true, text: `x ${SESSION_MEMORY_DIR_MARKER} ${dir}/` }])]
    expect(memoryPathsReminderTarget({ messages: msgs, sessionID: "ses_test", dir })).toBeUndefined()
  })

  test("uses the first user message when it is still unsent", () => {
    const msgs = [user("u1")]
    expect(String(memoryPathsReminderTarget({ messages: msgs, sessionID: "ses_test", dir })?.info.id)).toBe("u1")
  })
})
