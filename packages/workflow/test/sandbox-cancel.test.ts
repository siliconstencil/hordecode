import { describe, expect, it } from "bun:test"
import { evalScript } from "../src/sandbox"

describe("sandbox cancellation and idle wakeups", () => {
  it("rejects a parked guest when the abort signal fires", async () => {
    const controller = new AbortController()
    const pending = evalScript("return waitForever()", { waitForever: () => new Promise(() => {}) }, {
      signal: controller.signal,
      deadlineMs: 60_000,
    })
    controller.abort()
    await expect(pending).rejects.toThrow("cancelled")
  })

  it("does not poll a parked guest every millisecond", async () => {
    const realSetTimeout = globalThis.setTimeout
    let timers = 0
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      timers++
      return realSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout
    const controller = new AbortController()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    try {
      const pending = evalScript("return waitForever()", { waitForever: () => gate }, {
        signal: controller.signal,
        deadlineMs: 60_000,
      })
      await Bun.sleep(120)
      expect(timers).toBeLessThanOrEqual(3)
      controller.abort()
      await expect(pending).rejects.toThrow("cancelled")
    } finally {
      release()
      globalThis.setTimeout = realSetTimeout
    }
  })
})
