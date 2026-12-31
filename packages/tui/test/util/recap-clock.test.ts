import { describe, expect, test } from "bun:test"
import { createEffect, createRoot, createSignal } from "solid-js"
import { createRecapClock } from "../../src/util/recap-clock"
import { recapEligible, recapWakeDelay } from "../../src/util/recap"

describe("recap wake delay", () => {
  test("due time minus now, undefined once due or without activity", () => {
    expect(recapWakeDelay({ lastActivity: 1000, now: 1000, gapMs: 100 })).toBe(101)
    expect(recapWakeDelay({ lastActivity: 1000, now: 1100, gapMs: 100 })).toBeUndefined()
    expect(recapWakeDelay({ lastActivity: 0, now: 5, gapMs: 100 })).toBeUndefined()
  })
})

describe("recap clock on an idle open screen", () => {
  test("gap passes with no other change: one recap request; activity re-arms it", async () => {
    const gapMs = 60
    const requests: number[] = []
    let dispose = () => {}
    const [activity, setActivity] = createSignal(Date.now())
    createRoot((d) => {
      dispose = d
      const wake = createRecapClock(activity, gapMs)
      let requested: number | undefined
      createEffect(() => {
        wake.clock()
        const last = activity()
        if (!recapEligible({ enabled: true, isRoot: true, isMainAgent: true, working: false, pendingAssistant: false, lastActivity: last, now: Date.now(), gapMs })) return
        if (requested === last) return
        requested = last
        requests.push(last)
      })
    })
    try {
      expect(requests.length).toBe(0)
      await Bun.sleep(gapMs + 40)
      expect(requests.length).toBe(1)
      await Bun.sleep(gapMs)
      expect(requests.length).toBe(1)
      setActivity(Date.now())
      expect(requests.length).toBe(1)
      await Bun.sleep(gapMs + 40)
      expect(requests.length).toBe(2)
    } finally {
      dispose()
    }
  })
})

import { shouldRequestRecap } from "../../src/util/recap"

describe("recap never twice for one idle gap", () => {
  const stored = (lastActivity: number) => ({ type: "text", metadata: { recap: { lastActivity } } })
  // Mirrors the session view: each trigger re-runs the gate; a request records lastRequest; a reopen
  // starts a new view (lastRequest undefined) but sees the stored part once the server wrote it.
  function view(parts: unknown[]) {
    let lastRequest: { sessionID: string; lastActivity: number } | undefined
    let sent = 0
    return {
      trigger(activity: number) {
        if (!shouldRequestRecap({ eligible: true, parts, activity, sessionID: "s", lastRequest })) return
        lastRequest = { sessionID: "s", lastActivity: activity }
        sent++
      },
      get sent() {
        return sent
      },
    }
  }
  test("timer then focus-in", () => {
    const v = view([])
    v.trigger(100)
    v.trigger(100)
    expect(v.sent).toBe(1)
  })
  test("two rapid focus events", () => {
    const v = view([])
    v.trigger(100)
    v.trigger(100)
    v.trigger(100)
    expect(v.sent).toBe(1)
  })
  test("timer then reopen once the recap is stored", () => {
    const parts: unknown[] = []
    const first = view(parts)
    first.trigger(100)
    parts.push(stored(100))
    const reopened = view(parts)
    reopened.trigger(100)
    expect(first.sent + reopened.sent).toBe(1)
  })
  test("recap present then reopen", () => {
    const v = view([stored(100)])
    v.trigger(100)
    expect(v.sent).toBe(0)
  })
  test("new activity opens a new gap", () => {
    const v = view([stored(100)])
    v.trigger(200)
    expect(v.sent).toBe(1)
  })
})
