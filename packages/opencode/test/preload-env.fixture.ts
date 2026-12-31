import { expect, test } from "bun:test"

test("preload cleared the caller's skill disable flag", () => {
  expect(process.env["HORDECODE_DISABLE_CLAUDE_CODE_SKILLS"]).toBeUndefined()
})
