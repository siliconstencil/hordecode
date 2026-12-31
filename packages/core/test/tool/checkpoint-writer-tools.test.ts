import { describe, expect, it } from "bun:test"
import { CHECKPOINT_WRITER_TOOLS, checkpointWriterToolRefusal } from "../../src/tool/memory-path-guard"

// GPT-5+ models get apply_patch instead of edit/write, so the writer contract
// must carry apply_patch (MiMo 0.1.12 agent/prompt/checkpoint-writer.txt:154).
describe("checkpoint-writer tool contract", () => {
  it("allows apply_patch so GPT-5+ writers keep a file tool", () => {
    expect(CHECKPOINT_WRITER_TOOLS.has("apply_patch")).toBe(true)
    expect(checkpointWriterToolRefusal("checkpoint-writer", "apply_patch")).toBeUndefined()
  })

  it("keeps the rest of the contract and still refuses other tools", () => {
    for (const tool of ["read", "write", "edit", "apply_patch", "glob", "grep", "task"])
      expect(checkpointWriterToolRefusal("checkpoint-writer", tool)).toBeUndefined()
    expect(checkpointWriterToolRefusal("checkpoint-writer", "bash")).toContain('"bash" tool is outside that contract')
    expect(checkpointWriterToolRefusal("build", "bash")).toBeUndefined()
  })
})
