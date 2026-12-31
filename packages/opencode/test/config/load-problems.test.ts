import { afterEach, expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { ConfigAgent } from "../../src/config/agent"
import { ConfigCommand } from "../../src/config/command"
import { _test, loadProblemsReady, reason, reportLoadProblem } from "../../src/config/load-problems"

afterEach(() => _test())

const collect = () => {
  const batches: string[][] = []
  _test((lines) => batches.push(lines))
  return batches
}

test("problems that arrive together share one notice and repeats stay quiet", async () => {
  const batches = collect()
  reportLoadProblem("a")
  reportLoadProblem("b")
  reportLoadProblem("a")
  await Bun.sleep(700)
  reportLoadProblem("b")
  await Bun.sleep(700)
  expect(batches).toEqual([["a", "b"]])
})

test("reason is one short line and reads named errors", () => {
  expect(reason(new Error("first\nstack"))).toBe("first")
  expect(reason({ name: "X", data: { message: "bad yaml" } })).toBe("bad yaml")
  expect(reason("x".repeat(500)).length).toBe(160)
  expect(reason(new Error("", { cause: new Error("exited early") }))).toBe("exited early")
  expect(reason(new Error("/p/agent/x.md: Failed to parse"))).toBe("Failed to parse")
  expect(reason("")).toBe("it gave no reason")
})

test("in the TUI a notice waits until the interface listens, and paths are short", async () => {
  const batches = collect()
  const before = process.env["HORDECODE_TUI"]
  process.env["HORDECODE_TUI"] = "1"
  try {
    reportLoadProblem(`Skill ${path.join(process.cwd(), "skills", "a.md")} and ${path.join(os.homedir(), "b.md")}`)
    await Bun.sleep(700)
    expect(batches).toEqual([])
    loadProblemsReady()
    await Bun.sleep(700)
    expect(batches).toEqual([[`Skill ${path.join("skills", "a.md")} and ${path.join("~", "b.md")}`]])
  } finally {
    if (before === undefined) delete process.env["HORDECODE_TUI"]
    else process.env["HORDECODE_TUI"] = before
  }
})

test("an agent and a command file that cannot be parsed are named", async () => {
  const batches = collect()
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "load-problems-"))
  for (const kind of ["agent", "command"]) {
    await fs.mkdir(path.join(dir, kind))
    await Bun.write(path.join(dir, kind, "broken.md"), "---\nname: [unclosed\n---\nbody")
    await Bun.write(path.join(dir, kind, "good.md"), "---\ndescription: works\n---\nbody")
  }
  expect(Object.keys(await ConfigAgent.load(dir))).toEqual(["good"])
  expect(Object.keys(await ConfigCommand.load(dir))).toEqual(["good"])
  await Bun.sleep(700)
  const lines = batches.flat()
  expect(lines.some((line) => line.startsWith("Agent file "))).toBe(true)
  expect(lines.some((line) => line.startsWith("Command file "))).toBe(true)
  expect(lines.length).toBe(2)
})
