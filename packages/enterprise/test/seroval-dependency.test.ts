import { expect, test } from "bun:test"
import { createRequire } from "node:module"

const start = createRequire(Bun.resolveSync("@solidjs/start", import.meta.dir))
const seroval = await import(start.resolve("seroval"))

const polluted = {
  f: 127,
  m: [],
  t: {
    t: 10,
    i: 0,
    p: {
      s: 1,
      k: ["__proto__"],
      v: [{ t: 10, i: 1, p: { s: 1, k: ["polluted"], v: [{ t: 0, s: 42 }] } }],
    },
  },
}

test("does not let a deserialized key replace the prototype", () => {
  const result = seroval.fromJSON(polluted)
  expect(result.polluted).toBeUndefined()
  expect(Object.getPrototypeOf(result)?.polluted).toBeUndefined()
})

test("round-trips a normal object", () => {
  expect(seroval.fromJSON(seroval.toJSON({ a: 1, b: "x" }))).toEqual({ a: 1, b: "x" })
})
