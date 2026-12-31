import { describe, expect, test } from "bun:test"
import { limitCheck, startLoad } from "../../src/util/context-limit-floor"

const model = { id: "m1", providerID: "p1", limit: { context: 1_000_000, output: 64_000 } }
const turn = (input: number, read = 0) => ({ role: "assistant", tokens: { input, output: 10, reasoning: 0, cache: { read, write: 0 } } })

describe("context-limit floor", () => {
  test("start load is the first assistant reply's prompt size", () => {
    expect(startLoad([{ role: "user" }, turn(9_000, 30_000), turn(80_000)])).toBe(39_000)
    expect(startLoad([])).toBe(0)
  })

  test("a value whose usable window cannot hold the start load is low", () => {
    const low = limitCheck({ value: 60_000, cfg: {}, model, load: 39_000 })
    expect(low.low).toBe(true)
    // reserves: 20K compaction buffer + 20K output cap
    expect(low.floor).toBe(79_000)
    const ok = limitCheck({ value: 200_000, cfg: {}, model, load: 39_000 })
    expect(ok.low).toBe(false)
  })

  test("a value at or below the reserves is reported ignored, not as a full window", () => {
    const dead = limitCheck({ value: 30_000, cfg: {}, model, load: 39_000 })
    expect(dead.ignored).toBe(true)
    expect(dead.reserved).toBe(40_000)
    expect(limitCheck({ value: 40_000, cfg: {}, model, load: 0 }).ignored).toBe(true)
    expect(limitCheck({ value: 50_000, cfg: {}, model, load: 39_000 }).ignored).toBe(false)
    // At or above the window core applies no limit either.
    const wide = limitCheck({ value: 1_000_000, cfg: {}, model, load: 0 })
    expect(wide.ignoredAs).toBe("window")
    expect(dead.ignoredAs).toBe("reserves")
  })
})
