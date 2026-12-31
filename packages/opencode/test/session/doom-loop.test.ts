import { describe, expect, test } from "bun:test"
import { DOOM_LOOP_THRESHOLD, isDoomLoop } from "../../src/session/doom-loop"

const call = (tool: string, command: string, status = "completed") => ({ type: "tool", tool, state: { status, input: { command } } })
const step = { type: "step-start" }
const assistant = (id: string, ...parts: object[]) => ({ info: { id, role: "assistant" }, parts: [step, ...parts] as never[] })
const user = (id: string) => ({ info: { id, role: "user" }, parts: [{ type: "text" }] as never[] })
const ls = (status?: string) => call("bash", "ls", status)

describe("doom_loop counts steps, not parallel calls", () => {
  test("threshold stays 3", () => expect(DOOM_LOOP_THRESHOLD).toBe(3))

  test("three identical parallel calls in one step do not trigger", () => {
    const msgs = [user("u1"), assistant("a1", ls(), ls(), ls("running"))]
    expect(isDoomLoop(msgs, "a1", "bash", { command: "ls" })).toBe(false)
  })

  test("the same call in three consecutive steps (separate assistant messages) triggers", () => {
    const msgs = [user("u1"), assistant("a1", ls()), assistant("a2", ls()), assistant("a3", ls("running"))]
    expect(isDoomLoop(msgs, "a3", "bash", { command: "ls" })).toBe(true)
  })

  test("three step-start segments inside one message count as three steps", () => {
    const msgs = [assistant("a1", ls(), step, ls(), step, ls("running"))]
    expect(isDoomLoop(msgs, "a1", "bash", { command: "ls" })).toBe(true)
  })

  test("parallel copies inside each of three steps still trigger", () => {
    const msgs = [assistant("a1", ls(), ls()), assistant("a2", ls()), assistant("a3", ls(), ls("running"))]
    expect(isDoomLoop(msgs, "a3", "bash", { command: "ls" })).toBe(true)
  })

  test("a different call, a tool-less step or a user message breaks the streak", () => {
    const input = { command: "ls" }
    expect(isDoomLoop([assistant("a1", ls()), assistant("a2", call("bash", "pwd")), assistant("a3", ls())], "a3", "bash", input)).toBe(false)
    expect(isDoomLoop([assistant("a1", ls()), assistant("a2", ls(), call("read", "x")), assistant("a3", ls())], "a3", "bash", input)).toBe(false)
    expect(isDoomLoop([assistant("a1", ls()), assistant("a2", { type: "text" }), assistant("a3", ls())], "a3", "bash", input)).toBe(false)
    expect(isDoomLoop([assistant("a1", ls()), user("u2"), assistant("a2", ls()), assistant("a3", ls())], "a3", "bash", input)).toBe(false)
  })

  test("only two steps is below the threshold; unknown current message is a no-op", () => {
    expect(isDoomLoop([user("u1"), assistant("a2", ls()), assistant("a3", ls())], "a3", "bash", { command: "ls" })).toBe(false)
    expect(isDoomLoop([assistant("a1", ls())], "zz", "bash", { command: "ls" })).toBe(false)
  })
})
