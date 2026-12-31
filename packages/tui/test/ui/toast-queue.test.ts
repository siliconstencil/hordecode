import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { ALERT_MIN_MS, ALERT_QUEUE_LIMIT, createToasts } from "../../src/ui/toast"

beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
})

const make = () => createToasts(((key: string) => key) as never)

test("two warnings take turns, and both are in the history", () => {
  const toast = make()
  toast.show({ variant: "warning", message: "first", duration: 8000 })
  toast.show({ variant: "warning", message: "second", duration: 8000 })
  expect(toast.currentToast?.message).toBe("first")
  jest.advanceTimersByTime(ALERT_MIN_MS - 1)
  expect(toast.currentToast?.message).toBe("first")
  jest.advanceTimersByTime(1)
  expect(toast.currentToast?.message).toBe("second")
  jest.advanceTimersByTime(8000)
  expect(toast.currentToast).toBeNull()
  expect(toast.history.map((entry) => entry.message)).toEqual(["first", "second"])
})

test("an answer to the user shows at once, then the waiting warning follows", () => {
  const toast = make()
  toast.show({ variant: "error", message: "first" })
  toast.show({ variant: "warning", message: "second" })
  toast.show({ variant: "info", message: "copied", duration: 1000 })
  expect(toast.currentToast?.message).toBe("copied")
  jest.advanceTimersByTime(1000)
  expect(toast.currentToast?.message).toBe("second")
})

test("a burst stays bounded, and a repeated warning does not wait behind itself", () => {
  const toast = make()
  toast.show({ variant: "error", message: "same" })
  toast.show({ variant: "error", message: "same" })
  for (let i = 0; i < 20; i++) toast.show({ variant: "error", message: `e${i}` })
  const seen = new Set<string>()
  for (let i = 0; i < 60 && toast.currentToast; i++) {
    seen.add(toast.currentToast.message)
    jest.advanceTimersByTime(1000)
  }
  expect(toast.currentToast).toBeNull()
  expect([...seen]).toEqual(["same", ...Array.from({ length: ALERT_QUEUE_LIMIT }, (_, i) => `e${i}`)])
  expect(toast.history.length).toBe(22)
})
