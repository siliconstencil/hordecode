import { describe, expect, test } from "bun:test"
import {
  DURABLE_RE,
  SUBAGENT_DURABLE_LINE,
  SUBAGENT_MEMORY_WRITE_IDS,
  memoryTurnReminder,
  mergeMemoryCues,
  renderMemoryReminder,
  memoryToolAllowed,
  subagentMemoryNote,
  subagentVisibleMemoryDeletes,
} from "../../src/session/memory-teaching"
import { buildMemoryInstructions } from "../../src/session/memory-instructions"
import { SessionV1 } from "@opencode-ai/core/v1/session"

const root = "/mem"

function part(text: string, extra: Record<string, unknown> = {}) {
  return { type: "text", text, synthetic: false, ignored: false, id: "p", messageID: "m", sessionID: "s", ...extra }
}

function user(id: string, parts: ReturnType<typeof part>[], created = 1) {
  return {
    info: { id, role: "user", sessionID: "s", time: { created } },
    parts,
  } as unknown as SessionV1.WithParts
}

function assistant(id: string, parentID: string, parts: unknown[], created = 2) {
  return {
    info: { id, role: "assistant", parentID, sessionID: "s", time: { created } },
    parts,
  } as unknown as SessionV1.WithParts
}

function toolPart(tool: string, status = "completed") {
  return { type: "tool", id: `p-${tool}`, messageID: "m", sessionID: "s", tool, state: { status } }
}

async function prompt(name: string) {
  const url = name === "plan"
    ? new URL("../../src/session/prompt/plan-mode.txt", import.meta.url)
    : new URL(`../../../core/src/session/prompt/${name}.txt`, import.meta.url)
  return Bun.file(url).text()
}

describe("memory teaching: mode prompts", () => {
  test("harness and research carry the exact writable sentence; plan-mode carries the read-only variant", async () => {
    for (const name of ["harness", "research"]) {
      const text = await prompt(name)
      expect(text).toContain(
        "Memory: before resuming prior work, search `memory`; after a durable fix or decision, record it with `memory_add`.",
      )
    }
    const plan = await prompt("plan")
    expect(plan).toContain("Memory: before resuming prior work, search `memory`.")
    expect(plan).not.toContain("memory_add")
  })
})

describe("memory teaching: active recall removal", () => {
  test("prompt loop source no longer contains active recall text or injection", async () => {
    const source = await Bun.file(new URL("../../src/session/prompt.ts", import.meta.url)).text()
    expect(source).not.toContain("activeRecallText")
    // The MiMo 0.1.12 recall reminder came back as an opt-in (off by default with a
    // once-per-window variant). Its text lives in memory-enforce.ts; the
    // prompt loop may name it only as the window marker, inside the enforce.remind gate.
    const marker = "This session has memory at"
    const gate = source.indexOf("if (enforce.remind) {")
    expect(gate).toBeGreaterThan(-1)
    const hits = [...source.matchAll(new RegExp(marker, "g"))].map((m) => m.index!)
    expect(hits.length).toBeLessThanOrEqual(1)
    for (const at of hits) expect(at - gate).toBeGreaterThan(0)
    for (const at of hits) expect(at - gate).toBeLessThan(400)
  })
})

describe("memory teaching: memory block and rebuild protocol", () => {
  test("writable block has no active recall protocol and names the memory tool exactly once", () => {
    const block = buildMemoryInstructions({ memoryRoot: root, writable: true })
    expect(block).not.toContain("## Active recall protocol")
    expect(block).not.toContain("After a checkpoint rebuild")
    expect(block).not.toContain("Hordecode's `memory` tool searches this same tree")
    expect(block.split("`memory` tool").length - 1).toBe(1)
    expect(block).toContain("search first with the `memory` tool, or Grep/Read.")
  })

  test("read-only block names the memory tool exactly once and keeps the read search line", () => {
    const block = buildMemoryInstructions({ memoryRoot: root, writable: false })
    expect(block).not.toContain("## Active recall protocol")
    expect(block.split("`memory` tool").length - 1).toBe(1)
    expect(block).toContain("search first with the `memory` tool, or Grep/Read.")
    expect(block).toContain("search with `memory` or Grep/Read.")
  })
})

describe("memory teaching: subagent tool surface", () => {
  test("denies only write and maintenance memory tools to non-system subagents", () => {
    expect([...SUBAGENT_MEMORY_WRITE_IDS].sort()).toEqual([
      "memory_add",
      "memory_dump",
      "memory_forget",
      "memory_gc",
      "memory_session",
      "memory_status",
      "memory_update",
    ])
    const general = { name: "general", mode: "subagent" }
    expect(memoryToolAllowed(general, "memory")).toBe(true)
    for (const id of SUBAGENT_MEMORY_WRITE_IDS) expect(memoryToolAllowed(general, id)).toBe(false)
    expect([...subagentVisibleMemoryDeletes(general)].sort()).toEqual([...SUBAGENT_MEMORY_WRITE_IDS].sort())
    expect(memoryToolAllowed({ name: "build", mode: "primary" }, "memory_add")).toBe(true)
    expect(memoryToolAllowed({ name: "orchestrator", mode: "primary" }, "memory_add")).toBe(true)
    expect(memoryToolAllowed({ name: "explore", mode: "subagent" }, "memory_add")).toBe(false)
    for (const name of ["dream", "distill", "checkpoint-writer"]) {
      expect(memoryToolAllowed({ name, mode: "subagent" }, "memory_add")).toBe(true)
      expect([...subagentVisibleMemoryDeletes({ name, mode: "subagent" })]).toEqual([])
    }
  })
})

describe("memory teaching: subagent durable return line", () => {
  test("applies to non-system subagents and never to root primary or writer/dream/distill", () => {
    expect(SUBAGENT_DURABLE_LINE).toBe(
      "You are a subagent. Search `memory` when prior work matters; do not write durable memory. End with a `Durable:` line listing facts, decisions and paths the parent should record (or `Durable: none`).",
    )
    for (const name of ["general", "explore", "researcher"]) {
      expect(subagentMemoryNote({ name, mode: "subagent" })).toBe(SUBAGENT_DURABLE_LINE)
    }
    for (const name of ["checkpoint-writer", "dream", "distill"]) {
      expect(subagentMemoryNote({ name, mode: "subagent" })).toBeUndefined()
    }
    for (const name of ["build", "plan", "harness", "research", "orchestrator"]) {
      expect(subagentMemoryNote({ name, mode: "primary" })).toBeUndefined()
    }
  })
})

describe("memory teaching: coalesced turn reminder", () => {
  test("prior-work cues match positive and negative phrases case-insensitively", () => {
    const positives = [
      "Continue where we left off",
      "As before, fix the build",
      "Remember our decision?",
      "Geçen sefer ne yapmıştık",
      "önceki görevi sürdür",
      "Dün konuştuğumuz şeyi yap",
      "hatırla lütfen",
      "kaldığımız yerden devam et",
    ]
    for (const text of positives) {
      const m = [user("u1", [part(text)])]
      const r = memoryTurnReminder({ messages: m, user: m[0], writable: true })
      expect(r?.text).toContain("search memory before acting")
    }
    const negatives = ["Fix the login bug", "Explain this function", "whenever possible", "remove the redundant check", "dunya haritasi", "fundamental change"]
    for (const text of negatives) {
      const m = [user("u1", [part(text)])]
      expect(memoryTurnReminder({ messages: m, user: m[0], writable: true })).toBeUndefined()
    }
  })

  test("ignored or synthetic prior-work text is excluded", () => {
    const m = [user("u1", [part("remember the old build", { synthetic: true, ignored: true })])]
    expect(memoryTurnReminder({ messages: m, user: m[0], writable: true })).toBeUndefined()
  })

  test("successful edit fires one write reminder; failed/no-op edit does not; reads do not", () => {
    const m1 = [user("u1", [part("fix it")]), assistant("a1", "u1", [toolPart("edit", "completed")])]
    expect(memoryTurnReminder({ messages: m1, user: m1[0], writable: true })?.text).toContain("memory_add")
    const m2 = [user("u1", [part("fix it")]), assistant("a1", "u1", [toolPart("edit", "error")])]
    expect(memoryTurnReminder({ messages: m2, user: m2[0], writable: true })).toBeUndefined()
    const m3 = [user("u1", [part("fix it")]), assistant("a1", "u1", [toolPart("read", "completed")])]
    expect(memoryTurnReminder({ messages: m3, user: m3[0], writable: true })).toBeUndefined()
  })

  test("memory_add or memory_update in the turn suppresses the write reminder", () => {
    for (const tool of ["memory_add", "memory_update"]) {
      const m = [
        user("u1", [part("fix it")]),
        assistant("a1", "u1", [toolPart("edit", "completed"), toolPart(tool, "completed")]),
      ]
      expect(memoryTurnReminder({ messages: m, user: m[0], writable: true })).toBeUndefined()
    }
  })

  test("write disabled removes write wording but keeps the read cue", () => {
    const m1 = [user("u1", [part("fix it")]), assistant("a1", "u1", [toolPart("edit", "completed")])]
    expect(memoryTurnReminder({ messages: m1, user: m1[0], writable: false })).toBeUndefined()
    const m2 = [user("u1", [part("continue from the previous fix")]), assistant("a1", "u1", [toolPart("edit", "completed")])]
    const r = memoryTurnReminder({ messages: m2, user: m2[0], writable: false })
    expect(r?.text).toContain("search memory before acting")
    expect(r?.text).not.toContain("memory_add")
  })

  test("durable rule phrase fires write cue", () => {
    for (const text of ["from now on use bun", "always run tests", "never commit secrets", "her zaman test et", "unutma", "BUNDAN SONRA bunu yapma"]) {
      const m = [user("u1", [part(text)])]
      expect(memoryTurnReminder({ messages: m, user: m[0], writable: true })?.text).toContain("memory_add")
    }
  })

  test("child returns coalesce to one reminder per parent turn and ignore non-notification user text", () => {
    const notifications = Array.from({ length: 8 }, (_, i) =>
      part(`<supervisor-notification>\nchild ${i} completed\n</supervisor-notification>`, { synthetic: true }),
    )
    const m = [user("u1", [part("do work")]), user("u2", notifications, 3)]
    const r = memoryTurnReminder({ messages: m, user: m[1], writable: true })
    expect(r?.text).toContain("Subagent returned")
    expect(r?.turnKey).toBe("u1")
    expect(r?.text.length).toBeLessThanOrEqual(350)
  })

  test("all three cues coalesce into one reminder of at most 350 bytes", () => {
    const notifications = [part("<supervisor-notification>\nchild completed\n</supervisor-notification>", { synthetic: true })]
    const m = [
      user("u1", [part("previous work")]),
      assistant("a1", "u1", [toolPart("edit", "completed")]),
      user("u2", notifications, 3),
    ]
    const r = memoryTurnReminder({ messages: m, user: m[1], writable: true })
    expect(r).toBeDefined()
    expect(Buffer.byteLength(r!.text)).toBeLessThanOrEqual(350)
    expect(r!.text).toContain("Prior work:")
    expect(r!.text).toContain("memory_add")
    const turn = memoryTurnReminder({ messages: m, user: m[0], writable: true })
    expect(Buffer.byteLength(turn!.text)).toBeLessThanOrEqual(350)
  })
})

describe("memory teaching: sticky cues and wrapper", () => {
  test("reminder is wrapped and cues merge in fixed order without repeats", () => {
    const m = [user("u1", [part("continue from the previous fix")]), assistant("a1", "u1", [toolPart("edit", "completed")])]
    const r = memoryTurnReminder({ messages: m, user: m[0], writable: true })!
    expect(r.text.startsWith("<system-reminder>\n")).toBe(true)
    expect(r.text.endsWith("\n</system-reminder>")).toBe(true)
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(350)
    const prior = memoryTurnReminder({ messages: [m[0]], user: m[0], writable: true })!
    const merged = mergeMemoryCues(r.cues, prior.cues)
    expect(merged).toEqual(r.cues)
    expect(mergeMemoryCues(prior.cues, r.cues)).toEqual(r.cues)
    expect(renderMemoryReminder(merged)).toBe(r.text)
  })
})

describe("memory teaching: extreme regression", () => {
  test("600-step session, 5 rebuild preludes, depth-3 children and 8 returns keep memory bytes flat and one reminder per turn", async () => {
    const checkpoint = await Bun.file(new URL("../../../core/src/session/checkpoint.ts", import.meta.url)).text()
    expect(checkpoint).toContain("Memory recall protocol for this rebuild:")
    const block = buildMemoryInstructions({ memoryRoot: root, writable: true })
    const sizes = new Set<number>()
    const msgs: SessionV1.WithParts[] = [user("u1", [part("do work")])]
    let reminders = 0
    let lastKey: string | undefined
    for (let step = 0; step < 600; step++) {
      if (step === 1) msgs.push(assistant("a1", "u1", [toolPart("edit", "completed")]))
      const r = memoryTurnReminder({ messages: msgs, user: msgs[0], writable: true })
      if (r && r.turnKey !== lastKey) {
        reminders++
        lastKey = r.turnKey
      }
      sizes.add(Buffer.byteLength(block) + (r && r.turnKey !== lastKey ? 0 : 0))
    }
    expect(reminders).toBe(1)
    expect(sizes.size).toBe(1)
    const notifications = Array.from({ length: 8 }, () =>
      part("<supervisor-notification>\nchild done\n</supervisor-notification>", { synthetic: true }),
    )
    const returns = [msgs[0], user("u2", notifications, 10)]
    const r8 = memoryTurnReminder({ messages: returns, user: returns[1], writable: true })
    expect(r8?.text).toBeDefined()
    expect(r8?.turnKey).toBe("u1")
    for (let depth = 1; depth <= 3; depth++) {
      const agent = { name: "general", mode: "subagent" }
      expect(subagentMemoryNote(agent)).toBe(SUBAGENT_DURABLE_LINE)
      expect(memoryToolAllowed(agent, "memory")).toBe(true)
      expect([...subagentVisibleMemoryDeletes(agent)].length).toBe(7)
    }
  })
})

describe("memory teaching: durable phrase cue", () => {
  test("matches statements of lasting project rules", () => {
    for (const text of [
      "Here are the ground rules for this repo.",
      "This applies for the whole project.",
      "I say them once, so keep them.",
      "I will say it only once.",
      "Keep this in mind in later sessions.",
      "It matters for future sessions too.",
      "This is a team decision: tabs, not spaces.",
      "The team decided to drop Python 3.8.",
      "From now on run the linter first.",
      "Never commit generated files in this project.",
      "Always use pnpm in this project.",
    ]) {
      expect(DURABLE_RE.test(text.toLowerCase())).toBe(true)
    }
  })

  test("does not match ordinary task sentences", () => {
    for (const text of [
      "Fix the failing test in the parser.",
      "The ground is wet, add a weather check.",
      "Run the project build and report errors.",
      "Say it once more in the summary.",
      "Open a new session and list files.",
      "The team wants a faster build.",
      "Rename the decision table column.",
      "Print the rules from the config file.",
      "Delete every session older than a week.",
    ]) {
      expect(DURABLE_RE.test(text.toLowerCase())).toBe(false)
    }
  })
})
