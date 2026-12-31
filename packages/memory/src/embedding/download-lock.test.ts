import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { modelHost } from "./model-host"
import * as ModelFiles from "./model-files"
import { Service, layer } from "./service"

const body = "model-bytes".repeat(100)
const spec = {
  repo: "test/tiny",
  revision: "r1",
  files: [{ name: "onnx/model.onnx", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") }],
}

const roots: string[] = []
const tmp = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "download-lock-"))
  roots.push(dir)
  return dir
}
afterAll(async () => {
  for (const dir of roots) await fs.rm(dir, { recursive: true, force: true })
})

// Two processes, as two running instances: each asks for the same missing model at once.
async function requestsFromTwoProcesses(locked: boolean) {
  const dir = await tmp()
  let requests = 0
  let second = () => {}
  const both = new Promise<void>((resolve) => (second = resolve))
  const server = Bun.serve({
    port: 0,
    fetch: async () => {
      // Unlocked, the first response waits for the second request, so the overlap does not depend on timing.
      // Locked, there is no second request: the wait only keeps the lock held while the other process asks for it.
      if (++requests === 2) second()
      await Promise.race([both, Bun.sleep(locked ? 1500 : 15_000)])
      return new Response(body)
    },
  })
  // The script lives outside the package, so its imports are absolute.
  const from = (spec: string) => JSON.stringify(Bun.resolveSync(spec, import.meta.dir))
  const script = path.join(await tmp(), "child.ts")
  await Bun.write(
    script,
    `
    import { Effect } from ${from("effect")}
    import { EffectFlock } from ${from("@opencode-ai/core/util/effect-flock")}
    import { AppNodeBuilder } from ${from("@opencode-ai/core/effect/app-node-builder")}
    import { ensureModel } from ${from("./model-files")}
    import { underLock } from ${from("./service")}
    const flock = await Effect.runPromise(
      EffectFlock.Service.pipe(Effect.provide(AppNodeBuilder.build(EffectFlock.node))),
    )
    const lock = ${locked} ? (run) => Effect.runPromise(flock.withLock(Effect.promise(run), ${JSON.stringify("test-model:" + dir)})) : (run) => run()
    await underLock(lock, () => ensureModel(${JSON.stringify(spec)}, { dir: ${JSON.stringify(dir)}, baseUrl: ${JSON.stringify(`http://127.0.0.1:${server.port}`)}, others: () => [] }))
    process.exit(0)
  `,
  )
  try {
    const children = [0, 1].map(() =>
      Bun.spawn([process.execPath, script], { cwd: path.join(import.meta.dir, "../.."), stdout: "inherit", stderr: "inherit" }),
    )
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0])
    expect(await Bun.file(path.join(dir, spec.files[0]!.name)).text()).toBe(body)
    return requests
  } finally {
    await server.stop(true)
  }
}

describe("embedding model download across processes", () => {
  test("without a lock both processes download", async () => {
    expect(await requestsFromTwoProcesses(false)).toBe(2)
  }, 30_000)

  test("under the lock one process downloads", async () => {
    expect(await requestsFromTwoProcesses(true)).toBe(1)
  }, 30_000)
})

// The service with the model runtime and the download stubbed, so only the locking around them runs.
async function load(withLock: (body: Effect.Effect<unknown>, key: string) => Effect.Effect<unknown, unknown>) {
  const request = spyOn(modelHost, "request").mockImplementation((async (op: string) =>
    op === "probe" ? { embed: true } : undefined) as never)
  const ensure = spyOn(ModelFiles, "ensureModel").mockResolvedValue(undefined)
  try {
    const model = await Effect.gen(function* () {
      const service = yield* Service
      yield* service.available
      for (let i = 0; i < 200 && (yield* service.state) === "loading"; i++) yield* Effect.sleep("10 millis")
      return yield* service.model
    }).pipe(
      Effect.provide(layer.pipe(Layer.provide(Layer.succeed(EffectFlock.Service, { withLock } as never)))),
      Effect.runPromise,
    )
    return { model, dirs: ensure.mock.calls.map((call) => path.basename(call[1].dir)) }
  } finally {
    request.mockRestore()
    ensure.mockRestore()
  }
}

describe("embedding service download lock", () => {
  test("the download of a model runs under that model's lock", async () => {
    const keys: string[] = []
    const got = await load((body, key) => {
      keys.push(key)
      return body
    })
    expect(keys).toEqual(["memory-embedding-model:Xenova/bge-small-en-v1.5"])
    expect(got.model).toBe("Xenova/bge-small-en-v1.5")
  })

  test("a lock failure keeps the same model instead of falling back to the second one", async () => {
    const got = await load(() => Effect.fail(new Error("lock timeout")))
    expect(got).toEqual({ model: "Xenova/bge-small-en-v1.5", dirs: ["bge-small-en-v1.5"] })
  })
})
