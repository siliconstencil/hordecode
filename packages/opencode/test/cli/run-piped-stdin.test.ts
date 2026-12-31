import { describe, expect, test } from "bun:test"
import { PassThrough } from "node:stream"
import { readPipedStdin } from "../../src/cli/cmd/run-piped-stdin"

describe("readPipedStdin", () => {
  test("returns the piped text once the stream ends", async () => {
    const s = new PassThrough()
    const warned: string[] = []
    const p = readPipedStdin(s, { idleMs: 200, bounded: true, warn: (m) => warned.push(m) })
    s.write("hello ")
    s.end("world")
    expect(await p).toBe("hello world")
    expect(warned).toEqual([])
  })

  test("a silent stream prints the notice once and keeps waiting; late data is used", async () => {
    const s = new PassThrough()
    const warned: string[] = []
    const p = readPipedStdin(s, { idleMs: 30, bounded: true, warn: (m) => warned.push(m) })
    await Bun.sleep(120)
    expect(warned.length).toBe(1)
    expect(warned[0]).toContain("stdin")
    s.end("late")
    expect(await p).toBe("late")
    expect(warned.length).toBe(1)
  })

  test("no notice once the first chunk arrived in time", async () => {
    const s = new PassThrough()
    const warned: string[] = []
    const p = readPipedStdin(s, { idleMs: 30, bounded: true, warn: (m) => warned.push(m) })
    s.write("a")
    await Bun.sleep(100)
    s.end("b")
    expect(await p).toBe("ab")
    expect(warned).toEqual([])
  })

  test("without a message argument there is no notice", async () => {
    const s = new PassThrough()
    const warned: string[] = []
    const p = readPipedStdin(s, { idleMs: 30, bounded: false, warn: (m) => warned.push(m) })
    await Bun.sleep(100)
    s.end("x")
    expect(await p).toBe("x")
    expect(warned).toEqual([])
  })

  test("EOF without data proceeds at once with an empty string", async () => {
    const s = new PassThrough()
    s.end()
    const t = Date.now()
    expect(await readPipedStdin(s, { idleMs: 3000, bounded: true, warn: () => {} })).toBe("")
    expect(Date.now() - t).toBeLessThan(500)
  })
})
