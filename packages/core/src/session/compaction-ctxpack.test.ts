import { describe, expect, test } from "bun:test"
import {
  CHECKPOINT_PRIOR_MAX_CHARS,
  FILES_TOUCHED_LIMIT,
  filesTouched,
  mergePriorSummary,
  stripFilesTouched,
} from "./compaction"

const tool = (name: string, input: Record<string, unknown>, status = "completed", metadata: unknown = {}) => ({
  type: "tool",
  tool: name,
  state: { status, input, metadata },
})

describe("compaction prior state from checkpoint.md", () => {
  test("no checkpoint keeps the prior summary as is", () => {
    expect(mergePriorSummary({ previousSummary: "old" })).toBe("old")
    expect(mergePriorSummary({})).toBeUndefined()
    expect(mergePriorSummary({ previousSummary: "old", checkpoint: "   " })).toBe("old")
  })
  test("checkpoint is added after the prior compaction summary", () => {
    const merged = mergePriorSummary({ previousSummary: "old summary", checkpoint: "## Decisions\nD1" })!
    expect(merged.startsWith("old summary")).toBe(true)
    expect(merged).toContain("Session checkpoint (checkpoint.md")
    expect(merged).toContain("D1")
  })
  test("a checkpoint alone becomes the prior state", () => {
    expect(mergePriorSummary({ checkpoint: "D2" })).toContain("D2")
  })
  test("a large checkpoint is capped", () => {
    const merged = mergePriorSummary({ checkpoint: "x".repeat(CHECKPOINT_PRIOR_MAX_CHARS * 2) })!
    expect(merged.length).toBeLessThan(CHECKPOINT_PRIOR_MAX_CHARS + 400)
    expect(merged).toContain("[checkpoint truncated")
  })
})

describe("files-touched list", () => {
  test("lists the last five files with their latest events, relative to the worktree", () => {
    const msgs = [
      { parts: [tool("read", { filePath: "/w/docs/SPEC1.md" }), tool("read", { filePath: "/w/docs/SPEC2.md" })] },
      { parts: [tool("write", { filePath: "/w/src/a.py", content: "x" })] },
      { parts: [tool("edit", { filePath: "/w/src/b.py" }), tool("read", { filePath: "/w/docs/SPEC1.md" })] },
      { parts: [tool("read", { filePath: "/w/src/c.py" }), tool("edit", { filePath: "/w/src/c.py" })] },
      { parts: [tool("apply_patch", {}, "completed", { files: [{ relativePath: "src/d.py" }] })] },
      { parts: [tool("read", { filePath: "/w/ignored.md" }, "error")] },
    ]
    const out = filesTouched(msgs, "/w")!
    const lines = out.split("\n")
    expect(lines[0]).toBe("Files touched before this summary (re-read before editing):")
    expect(lines.length).toBe(FILES_TOUCHED_LIMIT + 1)
    // SPEC2 is the oldest and drops out; SPEC1 moved up by its second read.
    expect(out).not.toContain("SPEC2")
    expect(out).toContain("- docs/SPEC1.md (read)")
    expect(out).toContain("- src/c.py (read, edited)")
    expect(out).toContain("- src/d.py (edited)")
    expect(out).not.toContain("ignored.md")
    expect(Buffer.byteLength(out)).toBeLessThan(300)
  })
  test("no file tools means no list", () => {
    expect(filesTouched([{ parts: [{ type: "text" }] }], "/w")).toBeUndefined()
  })
  test("an earlier list does not pile up through the prior summary", () => {
    const summary = "## Goal\nship\n\nFiles touched before this summary (re-read before editing):\n- a.py (read)"
    expect(stripFilesTouched(summary)).toBe("## Goal\nship")
    expect(stripFilesTouched("plain")).toBe("plain")
    expect(stripFilesTouched(undefined)).toBeUndefined()
  })
})
