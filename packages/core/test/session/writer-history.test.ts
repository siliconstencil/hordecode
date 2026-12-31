import { describe, expect, test } from "bun:test"
import { MessageV2 } from "../../src/session/message-v2"

// The history the checkpoint writer reads. Newest first in, oldest first out.
const user = (id: string, ...parts: object[]) =>
  ({ info: { id, role: "user" }, parts: parts.length ? parts : [{ type: "text", text: id }] }) as never as MessageV2.WithParts
const reply = (id: string, parentID: string, extra: object = {}) =>
  ({ info: { id, role: "assistant", parentID, finish: "stop", ...extra }, parts: [] }) as never as MessageV2.WithParts
const read = (msgs: MessageV2.WithParts[], until?: string) =>
  MessageV2.filterCompacted(msgs.toReversed(), { until }).map((m) => m.info.id as string)

const before = [user("u1"), reply("a1", "u1"), user("u2"), reply("a2", "u2")]
const after = [user("u3"), reply("a3", "u3")]

describe("history of the checkpoint writer", () => {
  test("a compaction that failed hides nothing", () => {
    const error = { error: { name: "APIError" }, summary: true }
    expect(read([...before, user("c", { type: "compaction" }), reply("s", "c", error), ...after])).toEqual([
      "u1", "a1", "u2", "a2", "c", "s", "u3", "a3",
    ])
  })

  test("a compaction that is still running hides nothing", () => {
    expect(read([...before, user("c", { type: "compaction" })])).toEqual(["u1", "a1", "u2", "a2", "c"])
  })

  test("a finished compaction ends the history when no checkpoint was written before it", () => {
    const msgs = [...before, user("c", { type: "compaction" }), reply("s", "c", { summary: true }), ...after]
    expect(read(msgs)).toEqual(["c", "s", "u3", "a3"])
    expect(read(msgs, "gone")).toEqual(["c", "s", "u3", "a3"])
  })

  test("the tail that a compaction kept stays, in time order", () => {
    const compaction = user("c", { type: "compaction", tail_start_id: "u2" })
    expect(read([...before, compaction, reply("s", "c", { summary: true }), ...after])).toEqual([
      "u2", "a2", "c", "s", "u3", "a3",
    ])
  })

  test("messages between the last written one and a finished compaction are still read", () => {
    const msgs = [...before, user("c", { type: "compaction" }), reply("s", "c", { summary: true }), ...after]
    expect(read(msgs, "a1")).toEqual(["a1", "u2", "a2", "c", "s", "u3", "a3"])
    expect(read(msgs, "a3")).toEqual(["c", "s", "u3", "a3"])
  })

  test("a checkpoint message ends the history", () => {
    expect(read([...before, user("k", { type: "checkpoint" }), ...after], "u1")).toEqual(["k", "u3", "a3"])
  })
})
