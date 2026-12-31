import { expect, test } from "bun:test"
import { storedVerdict } from "../../src/component/goal-verdict"

const check = (verdict: unknown) => ({ type: "text", metadata: { goalCheck: { verdict } } })

test("the last stored verdict is read, anything else is ignored", () => {
  expect(storedVerdict([])).toBeUndefined()
  expect(storedVerdict([{ type: "text" }, check({ ok: "yes" }), { type: "tool", metadata: check({}).metadata }])).toBeUndefined()
  expect(
    storedVerdict([check({ ok: false, reason: "a", attempt: 1 }), check({ ok: false, impossible: true, reason: "b", attempt: 2 })]),
  ).toEqual({ ok: false, impossible: true, error: false, reason: "b", attempt: 2 })
})
