import { describe, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import * as OpenElsewhere from "../../src/routes/session/open-elsewhere"

function base() {
  return fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "open-elsewhere-"))
}

describe("open elsewhere", () => {
  test("another live process on the same session is reported, own marker is not", () => {
    const b = base()
    OpenElsewhere.mark("ses_a", b, 100)
    OpenElsewhere.mark("ses_a", b, 200)
    OpenElsewhere.mark("ses_b", b, 300)
    expect(OpenElsewhere.others("ses_a", b, 100, () => true)).toEqual([200])
    expect(OpenElsewhere.others("ses_b", b, 300, () => true)).toEqual([])
  })
  test("dead markers are ignored and removed", () => {
    const b = base()
    OpenElsewhere.mark("ses_a", b, 100)
    OpenElsewhere.mark("ses_a", b, 200)
    expect(OpenElsewhere.others("ses_a", b, 100, (pid) => pid !== 200)).toEqual([])
    expect(fs.existsSync(path.join(OpenElsewhere.dir(b), "200.json"))).toBe(false)
  })
  test("clear removes only the matching session marker", () => {
    const b = base()
    OpenElsewhere.mark("ses_a", b, 100)
    OpenElsewhere.clear("ses_other", b, 100)
    expect(fs.existsSync(path.join(OpenElsewhere.dir(b), "100.json"))).toBe(true)
    OpenElsewhere.clear("ses_a", b, 100)
    expect(fs.existsSync(path.join(OpenElsewhere.dir(b), "100.json"))).toBe(false)
  })
  test("warning text", () => {
    expect(OpenElsewhere.warning([])).toBeUndefined()
    expect(OpenElsewhere.warning([42])).toContain("another window (pid 42)")
    expect(OpenElsewhere.warning([1, 2])).toContain("2 other windows")
  })
})
