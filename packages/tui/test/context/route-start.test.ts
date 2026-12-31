import { expect, test } from "bun:test"
import { startRoute } from "../../src/context/route-start"

test("a start route that cannot be used falls back to the home screen instead of ending the start", () => {
  for (const value of ["notjson", "null", "[]", "{}", '"home"', '{"type":"session"}', '{"type":"plugin"}', '{"type":"x"}'])
    expect([value, startRoute(value)]).toEqual([value, undefined])
  expect(startRoute('{"type":"session","sessionID":"ses_1"}')).toEqual({ type: "session", sessionID: "ses_1" })
  expect(startRoute('{"type":"home"}')).toEqual({ type: "home" })
})
