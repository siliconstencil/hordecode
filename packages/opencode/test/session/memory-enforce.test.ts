import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import {
  memoryEnforceFlags,
  memoryGate,
  recallReminderText,
  MEMORY_GATE_MARKER,
  MEMORY_START_MARKER,
  projectMemoryDigest,
  shouldInjectStartMemory,
  pinnedRulesText,
  PIN_MARKER,
  PIN_MAX_CHARS,
  windowTarget,
} from "../../src/session/memory-enforce"
import { tmpdir } from "../fixture/fixture"

const user = (id: string, text: string, synthetic = false) => ({
  info: { id, role: "user" },
  parts: [{ type: "text", text, synthetic }],
})
const assistant = (id: string, parts: any[] = [{ type: "text", text: "done" }]) => ({
  info: { id, role: "assistant" },
  parts,
})
const tool = (name: string, input: Record<string, unknown> = {}) => ({
  type: "tool",
  tool: name,
  state: { status: "completed", input },
})
const root = "/data/memory"

describe("flags", () => {
  test("defaults: start, reinject and rank on, the rest off", () => {
    expect(memoryEnforceFlags({}, {})).toEqual({
      start: true,
      reinject: true,
      gate: false,
      remind: false,
      remindWindow: false,
      record: false,
      traces: false,
      pin: false,
      subagentPack: false,
      rank: "lines",
    })
  })

  test("config keys turn the defaults off and the opt-ins on", () => {
    expect(memoryEnforceFlags({ start: false }, {})).toMatchObject({ start: false, reinject: false })
    expect(memoryEnforceFlags({ reinject: false, rank: "off" }, {})).toMatchObject({
      start: true,
      reinject: false,
      rank: undefined,
    })
    expect(memoryEnforceFlags({ pin: true, remind_once: true, traces: true }, {})).toMatchObject({
      pin: true,
      remind: true,
      remindWindow: true,
      record: true,
      traces: false,
    })
  })

  test("a set environment variable wins over config, in both directions", () => {
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_START: "0" }).start).toBe(false)
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_REINJECT: "false" }).reinject).toBe(false)
    expect(memoryEnforceFlags({ start: false }, { HORDECODE_EXPERIMENTAL_MEMORY_START: "1" }).start).toBe(true)
    expect(memoryEnforceFlags({ pin: true }, { HORDECODE_EXPERIMENTAL_MEMORY_PIN: "0" }).pin).toBe(false)
    expect(memoryEnforceFlags({ remind_once: true }, { HORDECODE_EXPERIMENTAL_MEMORY_REMIND: "0" }).remind).toBe(false)
    expect(memoryEnforceFlags({ remind_once: true }, { HORDECODE_EXPERIMENTAL_MEMORY_REMIND: "1" })).toMatchObject({
      remind: true,
      remindWindow: false,
    })
  })

  test("disable_write turns the start default off and stops trace recording", () => {
    expect(memoryEnforceFlags({ disable_write: true }, {})).toMatchObject({ start: false, reinject: false })
    expect(memoryEnforceFlags({ disable_write: true, start: true }, {}).start).toBe(true)
    expect(memoryEnforceFlags({ disable_write: true, traces: true }, {}).record).toBe(false)
  })

  test("HORDECODE_ name wins over the OPENCODE_ fallback", () => {
    expect(
      memoryEnforceFlags(
        {},
        { HORDECODE_EXPERIMENTAL_MEMORY_START: "0", OPENCODE_EXPERIMENTAL_MEMORY_START: "1" },
      ),
    ).toMatchObject({ start: false, gate: false })
    expect(memoryEnforceFlags({}, { OPENCODE_EXPERIMENTAL_MEMORY_GATE: "true" })).toMatchObject({ gate: true })
  })
})

describe("projectMemoryDigest", () => {
  test("returns undefined when the project has no memory", async () => {
    await using tmp = await tmpdir()
    expect(await projectMemoryDigest({ dir: path.join(tmp.path, "missing") })).toBeUndefined()
  })

  test("carries MEMORY.md first and then the record files", async () => {
    await using tmp = await tmpdir()
    await fs.mkdir(path.join(tmp.path, "decision"), { recursive: true })
    await fs.writeFile(path.join(tmp.path, "decision", "add-1.md"), "money is integer cents")
    await fs.writeFile(path.join(tmp.path, "MEMORY.md"), "# Project memory\n## Rules\n- stdlib only\n")
    const text = (await projectMemoryDigest({ dir: tmp.path }))!
    expect(text.startsWith(`<system-reminder>\n${MEMORY_START_MARKER}`)).toBe(true)
    expect(text.indexOf("stdlib only")).toBeLessThan(text.indexOf("integer cents"))
    expect(text).toContain(path.join(tmp.path, "decision", "add-1.md"))
  })

  test("stays under the byte cap and names what it left out", async () => {
    await using tmp = await tmpdir()
    await fs.mkdir(path.join(tmp.path, "free"), { recursive: true })
    for (let i = 0; i < 20; i++) {
      const file = path.join(tmp.path, "free", `add-${i}.md`)
      await fs.writeFile(file, `record ${i} ` + "x".repeat(900))
      await fs.utimes(file, 1000 + i, 1000 + i)
    }
    const text = (await projectMemoryDigest({ dir: tmp.path, maxChars: 4000 }))!
    expect(text.length).toBeLessThanOrEqual(4000)
    expect(text).toContain("record 19 ")
    expect(text).not.toContain("record 0 ")
    expect(text).toMatch(/\d+ more records not shown/)
  })
})

describe("projectMemoryDigest past the cap", () => {
  const put = async (file: string, body: string, time: number) => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, body)
    await fs.utimes(file, time, time)
  }

  test("an old rule or decision record outlives newer notes", async () => {
    await using tmp = await tmpdir()
    await put(path.join(tmp.path, "decision", "add-0.md"), "store.py is frozen", 1000)
    await put(path.join(tmp.path, "rule", "add-0.md"), "money is integer cents", 1001)
    for (let i = 0; i < 20; i++) await put(path.join(tmp.path, "free", `add-${i}.md`), "x".repeat(900), 2000 + i)
    const text = (await projectMemoryDigest({ dir: tmp.path, maxChars: 4000 }))!
    expect(text).toContain("store.py is frozen")
    expect(text).toContain("money is integer cents")
    expect(text.length).toBeLessThanOrEqual(4000)
  })

  test("a record that does not fit does not hide the smaller ones after it", async () => {
    await using tmp = await tmpdir()
    await put(path.join(tmp.path, "decision", "add-1.md"), "y".repeat(9000), 2000)
    await put(path.join(tmp.path, "decision", "add-0.md"), "small old rule", 1000)
    expect(await projectMemoryDigest({ dir: tmp.path, maxChars: 4000 })).toContain("small old rule")
  })

  test("an oversize MEMORY.md leaves room for records", async () => {
    await using tmp = await tmpdir()
    const big = "# Project memory\n## Rules\n" + "- keep it small\n".repeat(600)
    await put(path.join(tmp.path, "MEMORY.md"), big, 2000)
    await put(path.join(tmp.path, "decision", "add-0.md"), "store.py is frozen", 1000)
    const text = (await projectMemoryDigest({ dir: tmp.path, maxChars: 4000 }))!
    expect(text).toContain("keep it small")
    expect(text).toContain("store.py is frozen")
    expect(text.length).toBeLessThanOrEqual(4000)
  })
})

describe("shouldInjectStartMemory", () => {
  test("fires on the first turn of a session only", () => {
    expect(shouldInjectStartMemory([user("u1", "add the summary command")])).toBe("u1")
    expect(shouldInjectStartMemory([user("u1", "a"), assistant("a1"), user("u2", "b")])).toBeUndefined()
  })

  test("comes back on the latest rebuild or compaction boundary", () => {
    for (const type of ["checkpoint", "compaction"]) {
      const boundary = { info: { id: "b", role: "user" }, parts: [{ type }] as any[] }
      const msgs = [user("u1", "a"), assistant("a1"), boundary, assistant("a2"), user("u2", "continue")]
      expect(shouldInjectStartMemory(msgs)).toBe("b")
      boundary.parts.push({ type: "text", text: `<system-reminder>\n${MEMORY_START_MARKER}`, synthetic: true })
      expect(shouldInjectStartMemory(msgs)).toBeUndefined()
    }
  })

  test("a block from before the boundary does not count", () => {
    const first = user("u1", "a")
    first.parts.push({ type: "text", text: `<system-reminder>\n${MEMORY_START_MARKER}`, synthetic: true })
    const boundary = { info: { id: "b", role: "user" }, parts: [{ type: "compaction" }] }
    expect(shouldInjectStartMemory([first, assistant("a1"), boundary])).toBe("b")
  })

  test("does not fire twice on one message", () => {
    const first = user("u1", "a")
    first.parts.push({ type: "text", text: `<system-reminder>\n${MEMORY_START_MARKER}`, synthetic: true })
    expect(shouldInjectStartMemory([first])).toBeUndefined()
  })
})

describe("memoryGate", () => {
  const run = (messages: any[], writable = true) => memoryGate({ messages, memoryRoot: root, writable })

  test("blocks a stop when a stated rule was not recorded", () => {
    const decision = run([user("u1", "Money is never a float."), assistant("a1", [tool("edit", { filePath: "/r/a.py" })])])
    expect(decision?.userID).toBe("u1")
    expect(decision?.text).toContain(MEMORY_GATE_MARKER)
  })

  test("passes after memory_add, memory_update or a memory file edit", () => {
    for (const call of [
      tool("memory_add", { content: "x" }),
      tool("memory_update"),
      tool("edit", { filePath: `${root}/projects/p/MEMORY.md` }),
    ]) {
      expect(run([user("u1", "always use tabs"), assistant("a1", [call])])).toBeUndefined()
    }
  })

  test("passes without a rule phrase, without writes enabled, and for synthetic text", () => {
    expect(run([user("u1", "add the summary command"), assistant("a1")])).toBeUndefined()
    expect(run([user("u1", "always use tabs"), assistant("a1")], false)).toBeUndefined()
    expect(run([user("u1", "you should always", true), assistant("a1")])).toBeUndefined()
  })

  test("asks once per user turn", () => {
    const first = [user("u1", "never use sqlite"), assistant("a1")]
    const gate = run(first)!
    expect(run([...first, user("g1", gate.text, true), assistant("a2")])).toBeUndefined()
    const next = run([...first, user("g1", gate.text, true), assistant("a2"), user("u2", "never add deps"), assistant("a3")])
    expect(next?.userID).toBe("u2")
  })

  test("leaves a failed or blocked turn alone", () => {
    const failed = { info: { id: "a1", role: "assistant", error: { name: "APIError" } }, parts: [] }
    const blocked = { info: { id: "a1", role: "assistant", finish: "tool-calls" }, parts: [] }
    expect(run([user("u1", "never use sqlite"), failed])).toBeUndefined()
    expect(run([user("u1", "never use sqlite"), blocked])).toBeUndefined()
  })

  test("waits for an answer before blocking", () => {
    expect(run([user("u1", "never use sqlite")])).toBeUndefined()
  })
})

describe("flags for the recall reminder and ranking", () => {
  test("remind is a switch and rank names a strategy", () => {
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_REMIND: "1" }).remind).toBe(true)
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_RANK: "lines" }).rank).toBe("lines")
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_RANK: "query" }).rank).toBe("query")
    expect(memoryEnforceFlags({}, { HORDECODE_EXPERIMENTAL_MEMORY_RANK: "0" }).rank).toBeUndefined()
  })
})

describe("recallReminderText", () => {
  test("carries the MiMo 0.1.12 lines with supervisor in place of actor", () => {
    const text = recallReminderText({ dir: "/m/sessions/s1", supervisor: true })
    expect(text).toContain("This session has memory at /m/sessions/s1/. Recall content")
    expect(text).toContain('- memory({ operation: "search", query: "<keyword>" })')
    expect(text).toContain('- task({ operation: "list" })')
    expect(text).toContain('- supervisor({ operation: "status", supervisor_id: "<id>" })')
    expect(text).toContain("Don't ask the user about something memory may already record.")
    expect(recallReminderText({ dir: "/m", supervisor: false })).not.toContain("supervisor(")
    expect(recallReminderText({ dir: "/m", supervisor: true, taskShell: true })).toContain("- task list")
  })
})

async function crowded(dir: string) {
  await fs.mkdir(path.join(dir, "decision"), { recursive: true })
  const write = async (name: string, body: string, age: number) => {
    const file = path.join(dir, "decision", name)
    await fs.writeFile(file, body)
    const at = new Date(Date.now() - age * 1000)
    await fs.utimes(file, at, at)
  }
  await write("old.md", "## Storage layer\n\n- The invoice exporter never edits `vault.py`.\n" + "context ".repeat(60), 9999)
  for (let i = 0; i < 25; i++)
    await write(`n${i}.md`, `## Note ${i}\n\n` + "progress on the unrelated dashboard widget. ".repeat(12), i)
}

describe("projectMemoryDigest ranking", () => {
  test("recency order drops an old rule behind newer notes", async () => {
    await using tmp = await tmpdir()
    await crowded(tmp.path)
    expect(await projectMemoryDigest({ dir: tmp.path })).not.toContain("vault.py")
  })

  test("query ranking brings the matching record in", async () => {
    await using tmp = await tmpdir()
    await crowded(tmp.path)
    const text = (await projectMemoryDigest({ dir: tmp.path, rank: "query", query: "extend the invoice exporter" }))!
    expect(text).toContain("vault.py")
    expect(text.length).toBeLessThanOrEqual(6000)
  })

  test("line index carries constraint lines even when the request shares no word with them", async () => {
    await using tmp = await tmpdir()
    await crowded(tmp.path)
    const text = (await projectMemoryDigest({ dir: tmp.path, rank: "lines", query: "add a csv dump" }))!
    expect(text).toContain("The invoice exporter never edits `vault.py`.")
    expect(text.length).toBeLessThanOrEqual(6000)
  })

  test("ranking changes nothing when everything fits", async () => {
    await using tmp = await tmpdir()
    await fs.writeFile(path.join(tmp.path, "MEMORY.md"), "## Rules\n- stdlib only\n")
    const plain = await projectMemoryDigest({ dir: tmp.path })
    expect(await projectMemoryDigest({ dir: tmp.path, rank: "lines", query: "x" })).toBe(plain!)
    expect(await projectMemoryDigest({ dir: tmp.path, rank: "query", query: "x" })).toBe(plain!)
  })
})

describe("pinned rules block", () => {
  test("flags: pin, observe and remind=window", () => {
    expect(
      memoryEnforceFlags(
        {},
        {
          HORDECODE_EXPERIMENTAL_MEMORY_PIN: "1",
          HORDECODE_EXPERIMENTAL_MEMORY_OBSERVE: "1",
          HORDECODE_EXPERIMENTAL_MEMORY_REMIND: "window",
        },
      ),
    ).toMatchObject({ pin: true, record: true, traces: false, remind: true, remindWindow: true })
  })

  test("carries user rule sentences verbatim and MEMORY.md rules, under the cap, with provenance", () => {
    const text = pinnedRulesText({
      userTexts: [
        "Please add the export command. From now on, never edit ledger/store.py; new code goes in new modules.",
        "Thanks, looks good.",
        "We decided: amounts are always printed with two decimals.",
      ],
      memory: "# Project memory\n## Rules\n- stdlib only\n- (none yet)\n## Decisions\n- JSONL storage\n## Notes\n- misc\n",
    })!
    expect(text).toContain(PIN_MARKER)
    expect(text).toContain("From now on, never edit ledger/store.py; new code goes in new modules.")
    expect(text).toContain("We decided: amounts are always printed with two decimals.")
    expect(text).not.toContain("looks good")
    expect(text).toContain("stdlib only")
    expect(text).toContain("JSONL storage")
    expect(text).not.toContain("misc")
    expect(text).toContain("Source:")
    expect(pinnedRulesText({ userTexts: Array.from({ length: 200 }, (_, i) => `Never touch file${i}.py again ever.`) })!.length).toBeLessThanOrEqual(PIN_MAX_CHARS)
  })

  test("nothing to pin gives undefined", () => {
    expect(pinnedRulesText({ userTexts: ["add a command"] })).toBeUndefined()
  })

  test("window target is the latest boundary, else the first user message, once", () => {
    const first = user("u1", "a")
    const boundary = { info: { id: "b", role: "user" }, parts: [{ type: "checkpoint" }] as any[] }
    expect(windowTarget([first, assistant("a1"), user("u2", "b")], "M")).toBe("u1")
    expect(windowTarget([first, assistant("a1"), boundary, user("u2", "b")], "M")).toBe("b")
    boundary.parts.push({ type: "text", text: "x M y", synthetic: true })
    expect(windowTarget([first, assistant("a1"), boundary, user("u2", "b")], "M")).toBeUndefined()
  })
})
