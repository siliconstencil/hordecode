import { afterEach, expect, jest, test } from "bun:test"
import { EventEmitter } from "node:events"
import type { spawn } from "node:child_process"
import { command, copyCommand } from "../src/clipboard"

afterEach(() => {
  jest.useRealTimers()
})

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stdin = { end: () => {} }
  kills: Array<string | number | undefined> = []
  kill(signal?: string | number) {
    this.kills.push(signal)
    return true
  }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test("clipboard command that never closes times out after 5s and kills the child", async () => {
  jest.useFakeTimers()
  const child = new FakeChild()
  const spawnImpl = (() => child) as unknown as typeof spawn
  let error: unknown
  command("wl-paste", ["-t", "image/png"], undefined, { spawn: spawnImpl }).then(
    () => {},
    (err) => {
      error = err
    },
  )

  await flush()
  jest.advanceTimersByTime(5_000)
  await flush()
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe("Clipboard command timed out after 5s")
  expect(child.kills).toEqual(["SIGTERM"])

  jest.advanceTimersByTime(1_000)
  expect(child.kills).toEqual(["SIGTERM", "SIGKILL"])
})

test("clipboard command clears timers when the child closes", async () => {
  jest.useFakeTimers()
  const child = new FakeChild()
  const spawnImpl = (() => child) as unknown as typeof spawn
  let settled = false
  const task = command("xclip", ["-selection", "clipboard"], undefined, { spawn: spawnImpl }).then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )

  await flush()
  child.emit("close", 0)
  await task
  expect(settled).toBeTrue()

  jest.advanceTimersByTime(10_000)
  expect(child.kills).toEqual([])
})

test("clipboard command surfaces non-zero exit", async () => {
  const child = new FakeChild()
  const spawnImpl = (() => child) as unknown as typeof spawn
  const task = command("xclip", [], undefined, { spawn: spawnImpl })
  child.emit("close", 1)
  await expect(task).rejects.toThrow("xclip exited with code 1")
})

test("prefers Wayland clipboard when available", () => {
  expect(copyCommand("linux", true, (name) => name === "wl-copy")).toEqual(["wl-copy"])
})

test("uses osascript on macOS", () => {
  expect(copyCommand("darwin", false, (name) => name === "osascript")).toEqual(["osascript"])
})

test("falls back through X11 clipboard commands", () => {
  expect(copyCommand("linux", true, (name) => name === "xclip")).toEqual(["xclip", "-selection", "clipboard"])
  expect(copyCommand("linux", false, (name) => name === "xsel")).toEqual(["xsel", "--clipboard", "--input"])
})

test("returns undefined when native clipboard is unavailable", () => {
  expect(copyCommand("linux", false, () => false)).toBeUndefined()
})
