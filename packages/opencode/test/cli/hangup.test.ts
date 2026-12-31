import { expect, test } from "bun:test"
import { EventEmitter } from "events"
import path from "path"
import { hangupEnds, keepDetached } from "../../src/cli/hangup"
import { installRunInterruptSignalHandlers } from "../../src/cli/checkpoint-signal"

test("a closed terminal ends only a process that has one", () => {
  expect(hangupEnds(() => false)).toBe(false)
  expect(hangupEnds((fd) => fd === 0)).toBe(true)
  expect(hangupEnds((fd) => fd === 1)).toBe(true)
  const emitter = new EventEmitter()
  keepDetached(emitter, true)
  expect(emitter.listenerCount("SIGHUP")).toBe(0)
  keepDetached(emitter, false)
  expect(emitter.listenerCount("SIGHUP")).toBe(1)
})

test.skipIf(process.platform === "win32")("nohup keeps the process although a dependency takes SIGHUP over", async () => {
  const file = path.join(import.meta.dir, "../fixture/hangup-probe.ts")
  const run = async (mode: string) => {
    const proc = Bun.spawn(["nohup", process.execPath, "--conditions=browser", file, mode], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    const reader = proc.stdout.getReader()
    await reader.read()
    proc.kill("SIGHUP")
    await proc.exited
    return new TextDecoder().decode((await reader.read()).value ?? new Uint8Array())
  }
  expect(await run("keep")).toContain("still here")
  expect(await run("plain")).not.toContain("still here")
})

test("run cleans up on a closed terminal before it ends", async () => {
  const emitter = new EventEmitter()
  const steps: string[] = []
  const off = installRunInterruptSignalHandlers({
    emitter,
    hangup: true,
    interrupt: async () => void steps.push("cleanup"),
    exit: (code) => void steps.push(`exit ${code}`),
  })
  emitter.emit("SIGHUP")
  await Bun.sleep(5)
  expect(steps).toEqual(["cleanup", "exit 129"])
  off()
  expect(emitter.listenerCount("SIGHUP")).toBe(0)
})
