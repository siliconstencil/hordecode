import { describe, test, expect } from "bun:test"
import { isIdleCheckpointEligible, countIdleSignals, idleDeltaStart, IDLE_TRIGGER_CONFIG } from "./checkpoint"

describe("idle checkpoint predicate", () => {
  test("threshold config documented", () => {
    expect("minUserTurns" in IDLE_TRIGGER_CONFIG).toBe(false)
    expect(IDLE_TRIGGER_CONFIG.minToolCalls).toBe(2)
    expect(IDLE_TRIGGER_CONFIG.debounceMs).toBe(30_000)
  })

  test("user turns alone are not eligible (Q&A-only delta)", () => {
    expect(isIdleCheckpointEligible({ userTurns: 3, toolCalls: 0 })).toBe(false)
    expect(isIdleCheckpointEligible({ userTurns: 5, toolCalls: 1 })).toBe(false)
  })

  test("eligible by tool calls (≥2)", () => {
    expect(isIdleCheckpointEligible({ userTurns: 1, toolCalls: 2 })).toBe(true)
    expect(isIdleCheckpointEligible({ userTurns: 0, toolCalls: 5 })).toBe(true)
  })

  test("not eligible - trivial 1-line Q&A", () => {
    expect(isIdleCheckpointEligible({ userTurns: 1, toolCalls: 0 })).toBe(false)
    expect(isIdleCheckpointEligible({ userTurns: 1, toolCalls: 1 })).toBe(false)
    expect(isIdleCheckpointEligible({ userTurns: 2, toolCalls: 0 })).toBe(false)
    expect(isIdleCheckpointEligible({ userTurns: 2, toolCalls: 1 })).toBe(false)
  })

  test("eligible mixed (2 turns +1 tool -> not eligible, but 2+2 -> eligible)", () => {
    expect(isIdleCheckpointEligible({ userTurns: 2, toolCalls: 1 })).toBe(false)
    expect(isIdleCheckpointEligible({ userTurns: 2, toolCalls: 2 })).toBe(true)
  })

  test("countIdleSignals correctly counts", () => {
    const msgs = [
      { info: { role: "user" }, parts: [{ type: "text", text: "hello" } as any] },
      { info: { role: "assistant" }, parts: [{ type: "tool", tool: "read" } as any, { type: "tool", tool: "bash" } as any] },
      { info: { role: "user" }, parts: [{ type: "text", text: "follow up" } as any] },
      { info: { role: "user" }, parts: [{ type: "text", text: "third turn" } as any] },
    ]
    const { userTurns, toolCalls } = countIdleSignals(msgs as any)
    expect(userTurns).toBe(3)
    expect(toolCalls).toBe(2)
    expect(isIdleCheckpointEligible({ userTurns, toolCalls })).toBe(true)
  })

  test("trivial session not counted as meaningful", () => {
    const trivial = [
      { info: { role: "user" }, parts: [{ type: "text", text: "hi" } as any] },
      { info: { role: "assistant" }, parts: [{ type: "text", text: "hello" } as any] },
    ]
    const { userTurns, toolCalls } = countIdleSignals(trivial as any)
    expect(isIdleCheckpointEligible({ userTurns, toolCalls })).toBe(false)
  })

  test("short real session with 2 tool calls is meaningful even with 1 user turn", () => {
    const shortReal = [
      { info: { role: "user" }, parts: [{ type: "text", text: "fix bug in foo.ts" } as any] },
      { info: { role: "assistant" }, parts: [{ type: "tool", tool: "read" } as any] },
      { info: { role: "assistant" }, parts: [{ type: "tool", tool: "edit" } as any] },
    ]
    const { userTurns, toolCalls } = countIdleSignals(shortReal as any)
    expect(toolCalls).toBe(2)
    expect(isIdleCheckpointEligible({ userTurns, toolCalls })).toBe(true)
  })

  test("file-only turn counts as user turn and is not silently dropped (2 text + 1 file-only = 3)", () => {
    const mixed = [
      { info: { role: "user" }, parts: [{ type: "text", text: "hello" } as any] },
      { info: { role: "user" }, parts: [{ type: "text", text: "follow up" } as any] },
      { info: { role: "user" }, parts: [{ type: "file", mime: "image/png", filename: "screenshot.png" } as any] },
    ]
    const { userTurns, toolCalls } = countIdleSignals(mixed as any)
    expect(userTurns).toBe(3)
    expect(toolCalls).toBe(0)
    expect(isIdleCheckpointEligible({ userTurns, toolCalls })).toBe(false)
  })

  test("synthetic-only reminder does not count as a user turn", () => {
    const synthetic = [
      {
        info: { role: "user" },
        parts: [{ type: "text", text: "<system-reminder>memory paths</system-reminder>", synthetic: true } as any],
      },
    ]
    const { userTurns, toolCalls } = countIdleSignals(synthetic as any)
    expect(userTurns).toBe(0)
    expect(toolCalls).toBe(0)
  })

  test("synthetic reminder beside a real text turn counts only the real turn", () => {
    const mixed = [
      { info: { role: "user" }, parts: [{ type: "text", text: "real question" } as any] },
      {
        info: { role: "user" },
        parts: [{ type: "text", text: "<system-reminder>recall</system-reminder>", synthetic: true } as any],
      },
    ]
    const { userTurns, toolCalls } = countIdleSignals(mixed as any)
    expect(userTurns).toBe(1)
    expect(toolCalls).toBe(0)
  })

  test("idleDeltaStart starts after the later of watermark and review mark", () => {
    const m = (id: string, role: string, parts: any[] = [{ type: "text", text: id }]) => ({ info: { id, role }, parts })
    const msgs = [
      m("a", "user"),
      m("b", "assistant", [{ type: "tool" }, { type: "tool" }]),
      m("c", "user"),
      m("d", "assistant", [{ type: "text", text: "answer" }]),
      m("e", "user"),
      m("f", "assistant", [{ type: "tool" }]),
    ]
    expect(idleDeltaStart(msgs, [undefined, undefined])).toBe(0)
    expect(idleDeltaStart(msgs, ["b", undefined])).toBe(2)
    expect(idleDeltaStart(msgs, ["b", "d"])).toBe(4)
    expect(idleDeltaStart(msgs, ["d", "b"])).toBe(4)
    // a mark that left the filtered slice is ignored
    expect(idleDeltaStart(msgs, ["gone", "b"])).toBe(2)
  })

  test("a mark inside a turn does not count the tool calls it already covers", () => {
    const m = (id: string, role: string, parts: any[]) => ({ info: { id, role }, parts })
    const msgs = [
      m("u", "user", [{ type: "text", text: "work" }]),
      m("t", "assistant", [{ type: "tool" }, { type: "tool" }]),
      m("x", "assistant", [{ type: "text", text: "done" }]),
    ]
    const signals = countIdleSignals(msgs.slice(idleDeltaStart(msgs, ["t"])) as any)
    expect(signals.toolCalls).toBe(0)
    expect(isIdleCheckpointEligible(signals)).toBe(false)
  })

  test("a delta of Q&A turns after a reviewed mark is not eligible; two new tool calls are", () => {
    const m = (id: string, role: string, parts: any[]) => ({ info: { id, role }, parts })
    const msgs = [
      m("a", "user", [{ type: "text", text: "do it" }]),
      m("b", "assistant", [{ type: "tool" }, { type: "tool" }, { type: "tool" }]),
      m("c", "user", [{ type: "text", text: "q1" }]),
      m("d", "assistant", [{ type: "text", text: "a1" }]),
      m("e", "user", [{ type: "text", text: "q2" }]),
      m("f", "assistant", [{ type: "text", text: "a2" }]),
      m("g", "user", [{ type: "text", text: "q3" }]),
      m("h", "assistant", [{ type: "text", text: "a3" }]),
    ]
    const qa = countIdleSignals(msgs.slice(idleDeltaStart(msgs, ["b"])) as any)
    expect(qa.userTurns).toBe(3)
    expect(isIdleCheckpointEligible(qa)).toBe(false)
    const work = [...msgs, m("i", "user", [{ type: "text", text: "edit" }]), m("j", "assistant", [{ type: "tool" }, { type: "tool" }])]
    expect(isIdleCheckpointEligible(countIdleSignals(work.slice(idleDeltaStart(work, ["b", "h"])) as any))).toBe(true)
  })
})
