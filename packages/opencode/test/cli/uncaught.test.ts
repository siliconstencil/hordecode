import { expect, test } from "bun:test"
import path from "path"
import { EventEmitter } from "events"
import { Uncaught } from "../../src/cli/uncaught"

const cwd = path.join(import.meta.dir, "../..")

async function run(install: boolean) {
  const code = `
    import { Uncaught } from "./src/cli/uncaught"
    if (${install}) Uncaught.install("test", (line) => console.error(line))
    setTimeout(() => { throw new Error("lost throw") }, 20)
    void Promise.reject(new Error("lost promise"))
    setTimeout(() => { console.log("work done"); process.exit(0) }, 300)
  `
  const proc = Bun.spawn([process.execPath, "--conditions=browser", "-e", code], { cwd, stdout: "pipe", stderr: "pipe" })
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out, err, exit }
}

test("an error nothing awaits ends a plain process, and not one that carries sessions", async () => {
  expect((await run(false)).exit).toBe(1)
  const kept = await run(true)
  expect(kept.exit).toBe(0)
  expect(kept.out).toContain("work done")
  expect(kept.err).toContain("the work goes on: lost promise")
  expect(kept.err).toContain("the work goes on: lost throw")
})

test("on the full screen a runtime warning is not printed", async () => {
  const code = (screen: boolean) => `
    import { EventEmitter } from "events"
    import { Uncaught } from "./src/cli/uncaught"
    Uncaught.install("test", ${screen ? "undefined" : "() => {}"})
    const emitter = new EventEmitter()
    for (let i = 0; i < 12; i++) emitter.on("x", () => {})
    setTimeout(() => process.exit(0), 100)
  `
  const printed = async (screen: boolean) => {
    const proc = Bun.spawn([process.execPath, "--conditions=browser", "-e", code(screen)], { cwd, stdout: "ignore", stderr: "pipe" })
    return new Response(proc.stderr).text()
  }
  expect(await printed(false)).toContain("--trace-warnings")
  expect(await printed(true)).not.toContain("--trace-warnings")
})

test("only commands that carry sessions go on", () => {
  expect([undefined, "run", "serve", "web", "acp", "attach"].map(Uncaught.carriesSessions)).toEqual(Array(6).fill(true))
  expect(["models", "db", "export", "mcp", "agent"].map(Uncaught.carriesSessions)).toEqual(Array(5).fill(false))
})

test("a repeating error is written ever less often", () => {
  const count = Uncaught.counter()
  expect(Array.from({ length: 1000 }, () => count("x")).filter((n) => n.write)).toHaveLength(10)
})

test("a closed output still ends the process, another stream error does not", () => {
  const stream = new EventEmitter()
  const codes: number[] = []
  Uncaught.endWithOutput(stream as unknown as NodeJS.WriteStream, (code) => void codes.push(code))
  stream.emit("error", Object.assign(new Error("x"), { code: "EAGAIN" }))
  expect(codes).toEqual([])
  stream.emit("error", Object.assign(new Error("x"), { code: "EPIPE" }))
  expect(codes).toEqual([1])
})
