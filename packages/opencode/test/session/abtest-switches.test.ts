import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { withDelegationWording } from "../../src/session/delegation-wording"
import { memoryEnforceFlags, SUBAGENT_PACK_MARKER, SUBAGENT_PACK_MAX_CHARS, subagentPackText } from "../../src/session/memory-enforce"
import { SKILL_SEARCH_GATED_TEXT, skillSearchReminder } from "../../src/session/reminders"
import { searchedThisTurn } from "../../src/tool/skill-search"
import DEEPSEEK from "../../src/session/prompt/deepseek.txt"
import SUPERVISOR from "../../src/tool/supervisor.txt"

const saved = { ...process.env }
afterEach(() => {
  for (const key of ["HORDECODE_AB_DELEGATION", "HORDECODE_AB_SKILL_GATED", "HORDECODE_SKILL_SEARCH_GATED"]) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe("A delegation wording", () => {
  test("off leaves text unchanged", () => {
    expect(withDelegationWording(DEEPSEEK, {})).toBe(DEEPSEEK)
    expect(withDelegationWording(SUPERVISOR, {})).toBe(SUPERVISOR)
  })
  test("on removes the 'trivial' exits only", () => {
    const env = { HORDECODE_AB_DELEGATION: "1" }
    const prompt = withDelegationWording(DEEPSEEK, env)
    const tool = withDelegationWording(SUPERVISOR, env)
    expect(prompt).not.toContain("Do not use it for trivial single-file lookups")
    expect(prompt).toContain("Independent read or research branches")
    expect(tool).not.toContain("trivial single-file lookups")
    expect(tool).toContain("Independent read/research branches are a good fit")
    expect(prompt.split("\n").length).toBe(DEEPSEEK.split("\n").length)
  })
})

describe("C skill search gate", () => {
  test("=0 restores the first-query order (product and lab names)", () => {
    process.env.HORDECODE_SKILL_SEARCH_GATED = "0"
    expect(skillSearchReminder({ currentUserAt: 1 })).toContain("You should call skill_search")
    delete process.env.HORDECODE_SKILL_SEARCH_GATED
    process.env.HORDECODE_AB_SKILL_GATED = "0"
    expect(skillSearchReminder({ currentUserAt: 1 })).toContain("You should call skill_search")
  })
  test("gated by default", () => {
    delete process.env.HORDECODE_SKILL_SEARCH_GATED
    delete process.env.HORDECODE_AB_SKILL_GATED
    expect(skillSearchReminder({ currentUserAt: 1 })).toBe(SKILL_SEARCH_GATED_TEXT)
    expect(skillSearchReminder({ currentUserAt: 2, previousUserAt: 1 })).toBeUndefined()
    expect(SKILL_SEARCH_GATED_TEXT).not.toContain("You should call")
  })
  test("one search per turn", () => {
    const user = { info: { role: "user" }, parts: [{ type: "text" }] }
    const asst = (callID: string) => ({ info: { role: "assistant" }, parts: [{ type: "tool", tool: "skill_search", callID }] })
    expect(searchedThisTurn([user, asst("a")], "a")).toBe(false)
    expect(searchedThisTurn([user, asst("a"), asst("b")], "b")).toBe(true)
    expect(searchedThisTurn([user, asst("a"), user, asst("b")], "b")).toBe(false)
  })
})

describe("B subagent pack", () => {
  test("opt-in by config or env, lab name accepted", () => {
    expect(memoryEnforceFlags({}, {}).subagentPack).toBe(false)
    expect(memoryEnforceFlags({ subagent_pack: true }, {}).subagentPack).toBe(true)
    expect(memoryEnforceFlags({}, { HORDECODE_SUBAGENT_MEMORY_PACK: "1" }).subagentPack).toBe(true)
    expect(memoryEnforceFlags({}, { HORDECODE_AB_SUBAGENT_PACK: "1" }).subagentPack).toBe(true)
    expect(memoryEnforceFlags({ subagent_pack: true }, { HORDECODE_SUBAGENT_MEMORY_PACK: "0" }).subagentPack).toBe(false)
  })
  test("capped, ranked, read-only cue", async () => {
    const base = process.env.TMPDIR ?? os.tmpdir()
    const dir = await fs.mkdtemp(path.join(base, "abpack-"))
    await fs.mkdir(path.join(dir, "learning"), { recursive: true })
    await fs.writeFile(path.join(dir, "MEMORY.md"), "# Project memory\n\n## Rules\n- Never touch prod.\n")
    await fs.writeFile(path.join(dir, "learning/deploy.md"), "Deploy port is 8743. " + "x ".repeat(2000))
    await fs.writeFile(path.join(dir, "learning/other.md"), "Unrelated color theme notes.")
    const text = await subagentPackText({ dir, brief: "write config with the deploy port" })
    expect(text).toContain(SUBAGENT_PACK_MARKER)
    expect(text).toContain("Never touch prod.")
    expect(text).toContain("8743")
    expect(text).not.toContain("color theme")
    expect(text).toContain("read-only")
    expect(text).toContain("do not search for them again")
    expect(text.length).toBeLessThanOrEqual(SUBAGENT_PACK_MAX_CHARS)
    await fs.rm(dir, { recursive: true })
  })
})
