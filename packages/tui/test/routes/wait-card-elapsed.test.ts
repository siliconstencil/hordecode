import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { supervisorWaitHeader } from "../../src/routes/session"

test("a running wait header shows its elapsed time in the tool duration format", () => {
  expect(supervisorWaitHeader("Waiting for", "Inspect the failing test", 1200)).toBe(
    "Waiting for — Inspect the failing test · 1.2s",
  )
  expect(supervisorWaitHeader("Waiting for", "Inspect the failing test", 65_000)).toBe(
    "Waiting for — Inspect the failing test · 1m 5s",
  )
  expect(supervisorWaitHeader("Waited for", "Inspect the failing test")).toBe(
    "Waited for — Inspect the failing test",
  )
})

test("the wait card ticks its elapsed time every second while it runs", () => {
  const source = readFileSync(join(import.meta.dir, "..", "..", "src", "routes", "session", "index.tsx"), "utf-8")
  expect(source).toContain("setInterval(() => setWaitNow(Date.now()), 1000)")
  expect(source).toContain("supervisorWaitHeader(")
})
