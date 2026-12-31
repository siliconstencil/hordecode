import { expect, test } from "bun:test"
import path from "path"

// The last allowed step of an agent has no tools. A step that has to look around first and then write one file needs
// room, and with 4 steps three of four real runs ended without brief.md.
test("no step of deep-research has a tight step number", async () => {
  const script = await Bun.file(path.join(import.meta.dir, "../src/builtin/deep-research.js")).text()
  const caps = [...script.matchAll(/\bsteps: (\w+),/g)].map((match) => match[1])
  expect(caps.length).toBeGreaterThanOrEqual(8)
  expect(new Set(caps)).toEqual(new Set(["STEP_CAP"]))
  expect(Number(/const STEP_CAP = (\d+)/.exec(script)?.[1])).toBeGreaterThanOrEqual(40)
})
