import { expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { workLeftOpen } from "../../src/session/compaction"

const user = (id: string, parts: unknown[] = [{ type: "text", text: id }]) =>
  ({ info: { id, role: "user" }, parts }) as unknown as SessionV1.WithParts
const assistant = (id: string, info: Record<string, unknown>) =>
  ({ info: { id, role: "assistant", ...info }, parts: [] }) as unknown as SessionV1.WithParts
const compact = user("c", [{ type: "compaction", auto: false }])
const open = (...before: SessionV1.WithParts[]) => workLeftOpen([...before, compact], compact.info.id)

test("a prompt that nobody answered is open work", () => {
  expect(open(user("a"), assistant("b", { finish: "tool-calls" }), user("queued"))).toBe(true)
})

test("a step that ended with tool calls is open work, a refused or finished one is not", () => {
  expect(open(user("a"), assistant("b", { finish: "tool-calls" }))).toBe(true)
  expect(open(user("a"), assistant("b", { finish: "tool-calls", error: { name: "MessageAbortedError" } }))).toBe(false)
  expect(open(user("a"), assistant("b", { finish: "stop" }))).toBe(false)
})

test("nothing before the compaction, or another compaction, is not open work", () => {
  expect(open()).toBe(false)
  expect(open(user("a"), compact)).toBe(false)
})
