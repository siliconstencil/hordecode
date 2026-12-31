import { describe, expect, test } from "bun:test"
import { buildMemoryInstructions, memoryInstructions } from "../../src/session/memory-instructions"

const root = "/scratch/home/memory"

describe("memory instructions", () => {
  const text = buildMemoryInstructions({ memoryRoot: root, writable: true })

  test("carries the MiMo file map with placeholders", () => {
    expect(text).toContain("# Memory system")
    expect(text).toContain(`${root}/projects/<project_id>/MEMORY.md`)
    expect(text).toContain(`${root}/sessions/<session_id>/checkpoint.md`)
    expect(text).toContain(`${root}/sessions/<session_id>/notes.md`)
    expect(text).toContain(`${root}/global/MEMORY.md`)
  })

  test("teaches the Hordecode five-section checkpoint, not MiMo eleven", () => {
    expect(text).toContain(
      "Five sections covering execution context, live resources, session metadata, discovered, and dead ends",
    )
    expect(text).toContain("Task content lives inside ### Execution context")
    expect(text).not.toContain("11 sections")
    expect(text).not.toContain("§4 Task tree")
    expect(text).not.toContain("§5 Current work")
  })

  test("uses the real global rebuild header", () => {
    expect(text).toContain('under the "## Global memory" header')
    expect(text).not.toContain('"# Global memory"')
  })

  test("writable text carries the direct-edit, notes, and what-not-to-do sections", () => {
    expect(text).toContain("## When to edit MEMORY.md directly")
    expect(text).toContain("## Notes scratchpad")
    expect(text).toContain("## What NOT to do")
    expect(text).not.toContain("## Active recall protocol")
    expect(text).not.toContain("After a checkpoint rebuild")
    expect(text).toContain("`memory` tool")
    expect(text).toContain("You may edit MEMORY.md when")
    expect(text).toContain("maintained by the checkpoint-writer subagent; do not edit it")
    expect(text).toContain("The checkpoint writer maintains the structured files")
    expect(text).not.toContain("written ONLY by")
    expect(text).not.toContain("sole curator")
  })

  test("read-only text keeps the four file entries with neutral wording", () => {
    const ro = buildMemoryInstructions({ memoryRoot: root, writable: false })
    expect(ro).toContain("Four core files")
    expect(ro).not.toContain(`${root}/projects/<project_id>/MEMORY.md`)
    expect(ro).toContain("Project memory (MEMORY.md)")
    expect(ro).toContain(`${root}/sessions/<session_id>/checkpoint.md`)
    expect(ro).toContain(`${root}/sessions/<session_id>/tasks/<id>/progress.md`)
    expect(ro).toContain(`${root}/global/MEMORY.md`)
    expect(ro).not.toContain("You may edit MEMORY.md when")
    expect(ro).not.toContain("## When to edit MEMORY.md directly")
    expect(ro).not.toContain("## Notes scratchpad")
    expect(ro).not.toContain("Append entries to it")
    expect(ro).not.toContain("## Active recall protocol")
    expect(ro).not.toContain("checkpoint writer maintains the structured files")
    expect(ro).toContain("Memory writing is disabled in this project")
    expect(ro).toContain("do not create memory files")
    expect(ro).toContain("not auto-loaded")
  })

  test("gate returns undefined for non-serving agents", () => {
    expect(memoryInstructions({ servesCheckpoint: false, memoryRoot: root, writable: true })).toBeUndefined()
    expect(memoryInstructions({ servesCheckpoint: true, memoryRoot: root, writable: true })).toBe(text)
  })

  test("byte-stable across calls", () => {
    expect(buildMemoryInstructions({ memoryRoot: root, writable: true })).toBe(text)
  })
})
