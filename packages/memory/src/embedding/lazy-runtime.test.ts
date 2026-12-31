import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// The process registers exactly one onnxruntime binding: the vendor copy that
// onnxruntime-node loads when the transformers pipeline starts. The service must
// never dlopen an exe-relative runtime/onnxruntime copy of it - that second
// registration was the MA1 crash. Other native addons (msgpackr,
// onnxruntime-node) legitimately call process.dlopen, so the stub records only
// loads from a runtime/onnxruntime directory. Each case runs in a fresh process
// because module-level state is under test.
const serviceModule = path.resolve(import.meta.dir, "service.ts")

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hordecode-lazy-runtime-"))
const fakeExe = path.join(root, "bin", "hordecode")

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function run(script: string) {
  const result = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env }, timeout: 60_000 })
  return { stdout: result.stdout.toString().trim(), code: result.exitCode }
}

const stub = `
  globalThis.__runtimeDlopen = []
  process.dlopen = (module, filename) => {
    if (filename.includes("/runtime/onnxruntime/")) globalThis.__runtimeDlopen.push(filename)
  }
`

describe("embedding service native binding", () => {
  test("importing the service module does not dlopen a runtime/onnxruntime binding", () => {
    const result = run(`
      ${stub}
      Object.defineProperty(process, "execPath", { value: ${JSON.stringify(fakeExe)}, configurable: true })
      await import(${JSON.stringify(serviceModule)})
      console.log(JSON.stringify(globalThis.__runtimeDlopen))
    `)
    expect(result.code).toBe(0)
    expect(result.stdout.split("\n").pop()).toBe("[]")
  })

  test("no model start dlopens a runtime/onnxruntime binding, across layer instances", () => {
    const result = run(`
      ${stub}
      Object.defineProperty(process, "execPath", { value: ${JSON.stringify(fakeExe)}, configurable: true })
      const { Effect } = await import("effect")
      const { Service, node } = await import(${JSON.stringify(serviceModule)})
      const { AppNodeBuilder } = await import(${JSON.stringify(Bun.resolveSync("@opencode-ai/core/effect/app-node-builder", import.meta.dir))})
      const layer = AppNodeBuilder.build(node)
      const start = Effect.gen(function* () {
        const svc = yield* Service
        yield* svc.available
        yield* Effect.sleep("50 millis")
      })
      await Effect.runPromise(start.pipe(Effect.provide(layer)))
      const afterFirst = globalThis.__runtimeDlopen.length
      await Effect.runPromise(start.pipe(Effect.provide(layer)))
      console.log(JSON.stringify({ afterFirst, total: globalThis.__runtimeDlopen.length, paths: globalThis.__runtimeDlopen }))
      process.exit(0)
    `)
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout.split("\n").pop()!)).toEqual({ afterFirst: 0, total: 0, paths: [] })
  })
})
