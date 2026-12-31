// Every instruction in the checkpoint writer prompt must name inputs
// the writer is given and actions its tools have. Field audit (30 days):
// Section 1.
import { describe, expect, test } from "bun:test"
import { composeWriterPromptForTest } from "@opencode-ai/core/session/checkpoint"
import { NOTES_TEMPLATE } from "@opencode-ai/core/session/checkpoint-templates"
import { formatLiveResources } from "@opencode-ai/core/session/live-resources"

const base = {
  checkpointFile: "/x/sessions/s/checkpoint.md",
  memoryFile: "/x/projects/p/MEMORY.md",
  taskMemDir: "/x/sessions/s/tasks",
  notesFile: "/x/sessions/s/notes.md",
  rangeDesc: "range",
  progressDiff: "",
}

describe("checkpoint writer prompt contract", () => {
  test("carries the runtime-collected live resources block", () => {
    const live = formatLiveResources({ isRepo: true, branch: "dev/x", status: " M a.ts\n?? b.md\n" })
    const prompt = composeWriterPromptForTest({ ...base, liveResources: live })
    expect(prompt).toContain("LIVE_RESOURCES")
    expect(prompt).toContain("branch: dev/x")
    expect(prompt).toContain(" M a.ts")
  })

  test("names only task actions the task tool has", () => {
    const prompt = composeWriterPromptForTest(base)
    for (const missing of ["/ progress /", "approve", "batch_create"]) expect(prompt).not.toContain(missing)
    expect(prompt).toContain("create / list / get / start / block / unblock / done / abandon / rename")
  })

  test("says which file tools each model family is offered", () => {
    const prompt = composeWriterPromptForTest(base)
    expect(prompt).toContain("plus write and edit (on GPT-5+ models apply_patch instead of those two)")
    for (const tool of ["bash", "multiedit"]) expect(prompt).not.toContain(`${tool},`)
  })

  test("gives the notes template it asks the writer to copy", () => {
    const prompt = composeWriterPromptForTest(base)
    expect(prompt).toContain(NOTES_TEMPLATE.trim())
  })

  test("never tells the writer to write progress.md", () => {
    const prompt = composeWriterPromptForTest(base)
    expect(prompt).not.toContain("'/progress.md'")
    expect(prompt).not.toContain("session-level progress.md")
    expect(prompt).not.toContain("into your main progress.md")
  })

  test("asks for one edit per file per message", () => {
    expect(composeWriterPromptForTest(base)).toContain("at most one Edit per file")
  })
})

describe("formatLiveResources", () => {
  test("caps the status list and reports the total", () => {
    const status = Array.from({ length: 45 }, (_, i) => `?? f${i}`).join("\n")
    const out = formatLiveResources({ isRepo: true, branch: "main", status })
    expect(out).toContain("first 30 of 45")
    expect(out).toContain("?? f29")
    expect(out).not.toContain("?? f30")
  })

  test("says clean and not-a-repo plainly", () => {
    expect(formatLiveResources({ isRepo: true, branch: "main", status: "" })).toContain("uncommitted: none")
    expect(formatLiveResources({ isRepo: false, branch: "", status: "" })).toContain("not a git repository")
  })
})
