import { describe, expect, test } from "bun:test"
import {
  SESSION_ENVIRONMENT_MARKER,
  SESSION_MEMORY_DIR_MARKER,
  buildEnvironmentReminderText,
  buildMemoryPathsReminderText,
  environmentReminderTarget,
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

const env = {
  directory: "/scratch/home/project/sub",
  worktree: "/scratch/home/project",
  vcs: "git",
  platform: "linux",
  date: "Sat Dec 05 2026",
}

describe("session environment reminder", () => {
  test("names the working dir, workspace root, repo state, platform, and date", () => {
    const text = buildEnvironmentReminderText(env)
    expect(text).toContain(SESSION_ENVIRONMENT_MARKER)
    expect(text).toContain(`Working directory: ${env.directory}`)
    expect(text).toContain(`Workspace root folder: ${env.worktree}`)
    expect(text).toContain("Is directory a git repo: yes")
    expect(text).toContain(`Platform: ${env.platform}`)
    expect(text).toContain(`Today's date: ${env.date}`)
  })

  test("reports a non-git workspace", () => {
    expect(buildEnvironmentReminderText({ ...env, vcs: undefined })).toContain("Is directory a git repo: no")
  })

  test("dedupes when a user part already carries the marker", () => {
    const msgs = [user("u1", [{ type: "text", synthetic: true, text: `x ${SESSION_ENVIRONMENT_MARKER}` }])]
    expect(
      environmentReminderTarget({ messages: msgs, sessionID: "ses_test", marker: SESSION_ENVIRONMENT_MARKER }),
    ).toBeUndefined()
  })

  test("fires on the newest unsent user message", () => {
    const msgs = [user("u1"), assistant("a1"), user("u2")]
    expect(
      String(
        environmentReminderTarget({ messages: msgs, sessionID: "ses_test", marker: SESSION_ENVIRONMENT_MARKER })?.info.id,
      ),
    ).toBe("u2")
  })

  test("fires again in a fresh window after a boundary", () => {
    const priorWindow = [
      user("u1", [{ type: "text", synthetic: true, text: `x ${SESSION_ENVIRONMENT_MARKER}` }]),
      assistant("a1"),
    ]
    // The boundary drops the prior window's messages, so the fulfilled marker is gone.
    const freshWindow = [assistant("a0"), user("u2")]
    expect(
      environmentReminderTarget({ messages: priorWindow, sessionID: "ses_test", marker: SESSION_ENVIRONMENT_MARKER }),
    ).toBeUndefined()
    expect(
      String(
        environmentReminderTarget({
          messages: freshWindow,
          sessionID: "ses_test",
          marker: SESSION_ENVIRONMENT_MARKER,
        })?.info.id,
      ),
    ).toBe("u2")
  })
})
