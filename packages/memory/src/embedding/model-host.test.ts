import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import { createModelHost, type ModelHost } from "./model-host"

const fake = new URL("./testing/fake-model-worker.ts", import.meta.url).href
const hosts: ModelHost[] = []
const make = (options: Parameters<typeof createModelHost>[0] = {}) => {
  const host = createModelHost({ url: fake, inline: async (op) => `inline:${op}`, ...options })
  hosts.push(host)
  return host
}
afterEach(() => hosts.splice(0).forEach((host) => host.close()))

describe("model host", () => {
  test("a busy model does not hold the caller's thread", async () => {
    const host = make()
    await host.request("echo", {})
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    await host.request("busy", { ms: 400 })
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(20)
  })

  test("a crashed worker fails its requests and the next one starts a new worker", async () => {
    const host = make()
    await expect(host.request("crash", {})).rejects.toThrow("model worker")
    expect(await host.request("echo", { value: "again" })).toBe("again")
  })

  test("after repeated crashes no further worker is started", async () => {
    const host = make()
    await expect(host.request("crash", {})).rejects.toThrow("model worker")
    await expect(host.request("crash", {})).rejects.toThrow("model worker")
    await expect(host.request("echo", {})).rejects.toThrow("gave up")
  })

  test("a build without the worker file runs the models in process", async () => {
    const host = make({ url: path.join(import.meta.dir, "no-such-worker.ts") })
    expect(await host.request("echo", {})).toBe("inline:echo")
    expect(await host.request("echo", {})).toBe("inline:echo")
  })

  test("releasing the last model stops the worker; another model in use keeps it", async () => {
    const host = make()
    await host.request("echo", {}, "embed")
    await host.request("echo", {}, "rerank")
    await host.release("rerank")
    expect(host.running()).toBe(true)
    await host.release("embed")
    expect(host.running()).toBe(false)
  })

  test("a process may end while a model is still loading", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { createModelHost } = await import(${JSON.stringify(path.join(import.meta.dir, "model-host.ts"))})
         const host = createModelHost({ url: ${JSON.stringify(fake)}, inline: async () => null })
         host.request("busy", { ms: 30000 }, "rerank").catch(() => {})
         setTimeout(() => console.log("main done"), 200)`,
      ],
      { stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    )
    expect(await child.exited).toBe(0)
    expect((await new Response(child.stdout).text()).trim()).toBe("main done")
  })
})
