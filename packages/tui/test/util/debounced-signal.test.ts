import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createDebouncedSignal } from "../../src/util/signal"

test("a debounced signal takes the last value after the wait", async () => {
  const { get, set, dispose } = createRoot((dispose) => {
    const [get, set] = createDebouncedSignal("", 20)
    return { get, set, dispose }
  })
  set("te")
  set("test")
  expect(get()).toBe("")
  await Bun.sleep(80)
  expect(get()).toBe("test")
  dispose()
})

test("a debounced signal stops when its owner is disposed", async () => {
  const { get, set, dispose } = createRoot((dispose) => {
    const [get, set] = createDebouncedSignal("", 20)
    return { get, set, dispose }
  })
  set("late")
  dispose()
  await Bun.sleep(80)
  expect(get()).toBe("")
})
