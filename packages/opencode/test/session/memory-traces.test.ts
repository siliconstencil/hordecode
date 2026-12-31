import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { commandKey, observeTraces, recordTraces, topTraces, TRACE_DIR } from "../../src/session/memory-traces"
import { projectMemoryDigest } from "../../src/session/memory-enforce"
import { tmpdir } from "../fixture/fixture"

const bash = (id: string, command: string, exit: number, output = "") => ({
  id,
  type: "tool",
  tool: "bash",
  state: { status: "completed", input: { command }, metadata: { exit, output } },
})
const failed = (id: string, tool: string, error: string) => ({
  id,
  type: "tool",
  tool,
  state: { status: "error", input: {}, error },
})
const user = (id: string, text: string) => ({ info: { id, role: "user" }, parts: [{ id: `${id}p`, type: "text", text }] })
const assistant = (id: string, parts: any[]) => ({ info: { id, role: "assistant" }, parts })

describe("commandKey", () => {
  test("drops cd, env, timeout, pipes and numbers", () => {
    expect(commandKey("cd /x && FOO=1 timeout 600 bun test test/a.test.ts 2>&1 | tail -20")).toBe(
      "bun test test/a.test.ts",
    )
    expect(commandKey("python3 -m pytest -q tests/test_7.py")).toBe(commandKey("python3 -m pytest -q tests/test_8.py"))
  })
})

describe("observeTraces", () => {
  test("sees a failing command, a rejection, a tool error, a user correction and a pass", () => {
    const msgs = [
      user("u1", "no, that is wrong: keep the old file format"),
      assistant("a1", [
        bash("p1", "bun test", 1, "1 fail\nexpected 2 got 3"),
        failed("p2", "edit", "The user rejected permission to use this specific tool call."),
        failed("p3", "edit", "oldString not found in /repo/src/a.ts"),
        bash("p4", "ls", 0),
      ]),
    ]
    const kinds = observeTraces(msgs).map((o) => o.kind)
    expect(kinds).toEqual(["correction", "command", "rejected", "tool-error", "pass"])
  })

  test("ignores the turns before the latest real user message", () => {
    const msgs = [assistant("a0", [bash("p0", "make", 2)]), user("u1", "add a flag"), assistant("a1", [])]
    expect(observeTraces(msgs)).toEqual([])
  })
})

describe("recordTraces", () => {
  test("dedupes by normalized key, counts recurrence and is idempotent per part", async () => {
    await using tmp = await tmpdir()
    const one = observeTraces([user("u", "go"), assistant("a", [bash("p1", "bun test test/x.test.ts", 1)])])
    const two = observeTraces([user("u", "go"), assistant("a", [bash("p2", "timeout 60 bun test test/x.test.ts", 1)])])
    await recordTraces(tmp.path, one, 1000)
    await recordTraces(tmp.path, one, 1000)
    await recordTraces(tmp.path, two, 2000)
    const files = await fs.readdir(path.join(tmp.path, TRACE_DIR))
    expect(files.length).toBe(1)
    const body = await fs.readFile(path.join(tmp.path, TRACE_DIR, files[0]!), "utf8")
    expect(body).toContain("recurrence: 2")
    expect(body).toContain("type: trace")
  })

  test("a pass in the failing turn records the fix and keeps the trace", async () => {
    await using tmp = await tmpdir()
    const turn = [user("u", "go"), assistant("a", [bash("p1", "make check", 2, "check: CALC_PROFILE=ci must be set\nmake: *** [Makefile:2: check] Error 2"), bash("p2", "CALC_PROFILE=ci make check", 0)])]
    await recordTraces(tmp.path, observeTraces(turn), 1)
    const top = await topTraces(tmp.path, 5, 2)
    expect(top.length).toBe(1)
    expect(top[0]).toContain("CALC_PROFILE=ci must be set")
    expect(top[0]).toContain("Then passed: `CALC_PROFILE=ci make check`")
  })

  test("three clean later turns resolve the trace", async () => {
    await using tmp = await tmpdir()
    await recordTraces(tmp.path, observeTraces([user("u0", "go"), assistant("a", [bash("p1", "bun test", 1)])]), 1)
    for (const n of [2, 3]) {
      await recordTraces(tmp.path, observeTraces([user(`u${n}`, "go"), assistant("a", [bash(`p${n}`, "bun test", 0)])]), n)
      await recordTraces(tmp.path, observeTraces([user(`u${n}`, "go"), assistant("a", [bash(`p${n}`, "bun test", 0)])]), n)
    }
    expect((await topTraces(tmp.path, 5, 4)).length).toBe(1)
    await recordTraces(tmp.path, observeTraces([user("u4", "go"), assistant("a", [bash("p4", "bun test", 0)])]), 4)
    expect(await topTraces(tmp.path, 5, 5)).toEqual([])
  })

  test("orders by severity x recurrence and keeps top N", async () => {
    await using tmp = await tmpdir()
    const msgs = [
      user("u", "go"),
      assistant("a", [
        bash("p1", "make lint", 1),
        failed("p2", "edit", "The user rejected permission to use this specific tool call."),
        bash("p3", "make lint", 1),
        bash("p4", "make lint", 1),
      ]),
    ]
    await recordTraces(tmp.path, observeTraces(msgs), 1)
    const top = await topTraces(tmp.path, 1, 2)
    expect(top.length).toBe(1)
    expect(top[0]).toContain("make lint")
  })
})

describe("digest with traces", () => {
  test("trace files are a section of their own, not records", async () => {
    await using tmp = await tmpdir()
    await fs.writeFile(path.join(tmp.path, "MEMORY.md"), "# Memory\n- stdlib only")
    await recordTraces(tmp.path, observeTraces([user("u", "go"), assistant("a", [bash("p1", "bun test", 1)])]), 1)
    const plain = (await projectMemoryDigest({ dir: tmp.path }))!
    expect(plain).not.toContain(TRACE_DIR)
    const text = (await projectMemoryDigest({ dir: tmp.path, traces: 5 }))!
    expect(text).toContain("Recurring failures")
    expect(text).toContain("bun test")
    expect(text).not.toContain(path.join(tmp.path, TRACE_DIR))
  })

  test("a digest can hold only traces", async () => {
    await using tmp = await tmpdir()
    await recordTraces(tmp.path, observeTraces([user("u", "go"), assistant("a", [bash("p1", "bun test", 1)])]), 1)
    expect(await projectMemoryDigest({ dir: tmp.path })).toBeUndefined()
    expect(await projectMemoryDigest({ dir: tmp.path, traces: 5 })).toContain("bun test")
  })

  test("skipMain leaves MEMORY.md out", async () => {
    await using tmp = await tmpdir()
    await fs.writeFile(path.join(tmp.path, "MEMORY.md"), "- stdlib only")
    await fs.mkdir(path.join(tmp.path, "rule"))
    await fs.writeFile(path.join(tmp.path, "rule", "r.md"), "never edit store.py")
    const text = (await projectMemoryDigest({ dir: tmp.path, skipMain: true }))!
    expect(text).not.toContain("stdlib only")
    expect(text).toContain("never edit store.py")
  })
})
