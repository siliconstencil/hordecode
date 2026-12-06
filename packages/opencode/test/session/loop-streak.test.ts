import { describe, expect, test } from "bun:test"
import {
  LOOP_STREAK_MAX_SPAN,
  applyAllPersistedCrops,
  applyPersistedCrops,
  cropMessagesForStreak,
  cropMetadata,
  detectStreak,
  extractAllCrops,
  streakKey,
  type StreakMessage,
} from "../../src/session/loop-streak"

const reasoning = (text: string) => [{ type: "reasoning", text }] as any
const tool = (name: string, input: unknown) => [{ type: "tool", tool: name, state: { input } }] as any
const text = (body: string) => [{ type: "text", text: body }] as any
const msg = (id: string, role: "user" | "assistant", parts: any[]): StreakMessage => ({
  info: { id, role },
  parts,
})

describe("loop-streak", () => {
  test("keys on normalized reasoning first", () => {
    const a = streakKey(reasoning("Let me  check the FILE"))
    const b = streakKey(reasoning("let me check the file"))
    expect(a).toBe(b)
    expect(a.startsWith("reason:")).toBe(true)
  })

  test("detects three identical trailing reasoning steps", () => {
    const entries = [
      { id: "1", key: streakKey(reasoning("same")) },
      { id: "2", key: streakKey(reasoning("same")) },
      { id: "3", key: streakKey(reasoning("same")) },
    ]
    expect(detectStreak(entries)?.length).toBe(3)
  })

  test("does not detect a changed reasoning step", () => {
    const entries = [
      { id: "1", key: streakKey(reasoning("same")) },
      { id: "2", key: streakKey(reasoning("same")) },
      { id: "3", key: streakKey(reasoning("different")) },
    ]
    expect(detectStreak(entries)).toBeUndefined()
  })

  test("falls back to the exact tool signature for thinking-less steps", () => {
    const entries = [
      { id: "1", key: streakKey(tool("read", { path: "a" })) },
      { id: "2", key: streakKey(tool("read", { path: "a" })) },
      { id: "3", key: streakKey(tool("read", { path: "a" })) },
    ]
    expect(detectStreak(entries)?.key.startsWith("tool:")).toBe(true)
  })

  test("does not detect a step with no key", () => {
    const entries = [
      { id: "1", key: "" },
      { id: "2", key: "" },
      { id: "3", key: "" },
    ]
    expect(detectStreak(entries)).toBeUndefined()
  })
})

const SAME_KEY = streakKey(reasoning("same"))
const FRESH_KEY = streakKey(reasoning("fresh"))

const userWithSpan = (id: string, fromId: string, toId: string, key = SAME_KEY): StreakMessage =>
  msg(id, "user", [
    { type: "text", text: "user said something" },
    {
      type: "text",
      text: "",
      synthetic: true,
      ignored: true,
      metadata: cropMetadata({ fromId, toId, anchorId: undefined, key, length: 3, truncated: false }),
    },
  ])

describe("detectStreak span", () => {
  test("default max span is 64", () => {
    expect(LOOP_STREAK_MAX_SPAN).toBe(64)
  })

  test("truncates a long tail to the trailing max span", () => {
    const entries = [
      { id: "m0", key: "prev" },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `m${i + 1}`, key: "k" })),
    ]
    expect(detectStreak(entries, 3, 4)).toEqual({
      fromId: "m7",
      toId: "m10",
      anchorId: "m6",
      key: "k",
      length: 4,
      truncated: true,
    })
  })
})

describe("cropMessagesForStreak", () => {
  test("omits only matching assistants inside the id range", () => {
    const shared = reasoning("same")
    const key = streakKey(shared)
    const messages = [
      msg("u0", "user", text("go")),
      msg("a0", "assistant", reasoning("plan")),
      msg("a1", "assistant", shared),
      msg("a1narr", "assistant", text("narrative only")),
      msg("a2", "assistant", shared),
      msg("b1", "assistant", shared),
    ]
    const crop = cropMessagesForStreak(messages, {
      fromId: "a1",
      toId: "a2",
      anchorId: "a0",
      key,
      length: 2,
      truncated: false,
    })
    expect(crop.omitted).toEqual(["a1", "a2"])
    expect(crop.kept.map((m) => m.info.id)).toEqual(["u0", "a0", "a1narr", "b1"])
  })

  test("cropMetadata records a loop_streak_crop origin", () => {
    expect(
      cropMetadata({ fromId: "a1", toId: "a3", anchorId: "a0", key: "k", length: 3, truncated: true }),
    ).toEqual({
      origin: { kind: "loop_streak_crop", fromId: "a1", toId: "a3", key: "k", truncated: true },
    })
  })
})

describe("persisted crops", () => {
  test("extractAllCrops reads every span from user text parts", () => {
    const messages = [
      msg("u0", "user", text("go")),
      msg("a1", "assistant", reasoning("same")),
      userWithSpan("u1", "a1", "a1"),
      msg("a2", "assistant", reasoning("fresh")),
      userWithSpan("u2", "a2", "a2", FRESH_KEY),
    ]
    expect(extractAllCrops(messages)).toEqual([
      { fromId: "a1", toId: "a1", key: SAME_KEY, truncated: false },
      { fromId: "a2", toId: "a2", key: FRESH_KEY, truncated: false },
    ])
  })

  test("applyPersistedCrops is idempotent and stable as messages grow", () => {
    const messages = [
      msg("u0", "user", text("go")),
      msg("a0", "assistant", reasoning("plan")),
      msg("a1", "assistant", reasoning("same")),
      msg("a2", "assistant", reasoning("same")),
      userWithSpan("u1", "a1", "a2"),
    ]
    const crops = extractAllCrops(messages)
    const once = applyPersistedCrops(messages, crops)
    expect(once.omitted).toEqual(["a1", "a2"])
    const twice = applyPersistedCrops(once.kept, crops)
    expect(twice.omitted).toEqual([])
    expect(twice.kept.map((m) => m.info.id)).toEqual(once.kept.map((m) => m.info.id))
    const withLater = [...messages, msg("a3", "assistant", reasoning("fresh plan"))]
    expect(applyPersistedCrops(withLater, crops).kept.map((m) => m.info.id)).toEqual([
      "u0",
      "a0",
      "u1",
      "a3",
    ])
  })

  test("applyAllPersistedCrops does nothing when the feature is disabled", () => {
    const messages = [
      msg("u0", "user", text("go")),
      msg("a1", "assistant", reasoning("same")),
      msg("a2", "assistant", reasoning("same")),
      userWithSpan("u1", "a1", "a2"),
    ]
    const disabled = applyAllPersistedCrops(messages, false)
    expect(disabled.omitted).toEqual([])
    expect(disabled.kept.map((m) => m.info.id)).toEqual(["u0", "a1", "a2", "u1"])
    const enabled = applyAllPersistedCrops(messages, true)
    expect(enabled.omitted).toEqual(["a1", "a2"])
    expect(enabled.kept.map((m) => m.info.id)).toEqual(["u0", "u1"])
  })
})
