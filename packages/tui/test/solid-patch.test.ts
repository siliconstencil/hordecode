import { expect, test } from "bun:test"
import { createRoot, onCleanup } from "solid-js"

// patches/solid-js: a cleanup that disposes its own owner again must not run the cleanups twice.
test("a cleanup that disposes its owner runs once", () => {
  let runs = 0
  createRoot((dispose) => {
    onCleanup(() => {
      runs += 1
      if (runs < 5) dispose()
    })
    dispose()
  })
  expect(runs).toBe(1)
})
