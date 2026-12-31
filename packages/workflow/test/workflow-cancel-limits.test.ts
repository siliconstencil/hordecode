import { describe, expect, it } from "bun:test"
import { clampRetryAttempts, MAX_RETRY_ATTEMPTS, resolveWaitTimeoutMs } from "../src/limits"
import { makeSemaphore } from "../src/runtime"

describe("workflow bounded waits and retry clamps", () => {
  it("clamps retry attempts to the upper bound", () => {
    expect(clampRetryAttempts(100)).toEqual({ attempts: MAX_RETRY_ATTEMPTS, clamped: true, requested: 100 })
    expect(clampRetryAttempts(MAX_RETRY_ATTEMPTS).clamped).toBe(false)
    expect(clampRetryAttempts(undefined)).toEqual({ attempts: 1, clamped: false, requested: undefined })
    expect(clampRetryAttempts(0)).toEqual({ attempts: 1, clamped: false, requested: 0 })
  })

  it("defaults wait timeouts to the remaining script deadline", () => {
    expect(resolveWaitTimeoutMs(undefined, 10_000, 4_000)).toBe(6_000)
    expect(resolveWaitTimeoutMs(500, 10_000, 4_000)).toBe(500)
  })

  it("returns zero when the script deadline has already passed", () => {
    expect(resolveWaitTimeoutMs(undefined, 4_000, 4_000)).toBe(0)
  })

  it("does not run a queued thunk after its signal aborts", async () => {
    const sem = makeSemaphore(1)
    let release: () => void = () => {}
    const held = sem.run(() => new Promise<void>((resolve) => (release = resolve)))
    let ran = false
    const controller = new AbortController()
    const queued = sem.run(
      async () => {
        ran = true
      },
      { signal: controller.signal },
    )
    controller.abort()
    release()
    await held
    await expect(queued).rejects.toThrow("cancelled")
    expect(ran).toBe(false)
  })

  it("rejects a queued thunk when its wait deadline expires", async () => {
    const sem = makeSemaphore(1)
    let release: () => void = () => {}
    const held = sem.run(() => new Promise<void>((resolve) => (release = resolve)))
    let ran = false
    const queued = sem.run(
      async () => {
        ran = true
      },
      { timeoutMs: 10 },
    )
    await expect(queued).rejects.toThrow("timed out")
    release()
    await held
    expect(ran).toBe(false)
  })
})
