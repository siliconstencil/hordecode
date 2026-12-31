import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createReranker, rerankPassage, type Scorer } from "./reranker"

const roots: string[] = []
const tmp = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rerank-test-"))
  roots.push(dir)
  return dir
}
const servers: { stop: (force?: boolean) => unknown }[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true)
  for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

const content = "tiny model bytes"
const files = [{ name: "onnx/model.onnx", bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") }]
const serve = (handler: () => Response) => {
  let requests = 0
  const server = Bun.serve({ port: 0, fetch: () => (requests++, handler()) })
  servers.push(server)
  return { url: `http://localhost:${server.port}`, requests: () => requests }
}

const items = [
  { body: "alpha", score: 3 },
  { body: "bravo", score: 2 },
  { body: "charlie", score: 1 },
]
const byLength: Scorer = { score: async (_q, passages) => passages.map((p) => p.length), dispose: async () => {} }

const make = async (scorer: () => Promise<Scorer>, options: { capMs?: number; idleMs?: number } = {}) => {
  const dir = await tmp()
  const source = serve(() => new Response(content))
  return createReranker({ dir, files, baseUrl: source.url, runtime: async () => scorer, ...options })
}

describe("rerank", () => {
  test("reorders by model score and keeps the score column in rank order", async () => {
    const r = await make(async () => byLength)
    r.warm()
    await r.settled()
    const out = await r.rerank("q", items)
    expect(out.map((x) => x.body)).toEqual(["charlie", "alpha", "bravo"])
    expect(out.map((x) => x.score)).toEqual([3, 2, 1])
    expect(r.state()).toBe("ready")
  })

  test("only the first ten hits are scored", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ body: "x".repeat(i + 1), score: 12 - i }))
    const r = await make(async () => byLength)
    r.warm()
    await r.settled()
    const out = await r.rerank("q", many)
    expect(out[0]!.body.length).toBe(10)
    expect(out.slice(10)).toEqual(many.slice(10))
  })

  test("a model that fails to load keeps the order and reports unavailable", async () => {
    const r = await make(async () => Promise.reject(new Error("broken model")))
    expect(await r.rerank("q", items)).toEqual(items)
    await r.settled()
    expect(r.state()).toBe("unavailable")
    expect(await r.rerank("q", items)).toEqual(items)
  })

  test("no runtime: nothing is downloaded", async () => {
    const source = serve(() => new Response(content))
    const r = createReranker({ dir: await tmp(), files, baseUrl: source.url, runtime: async () => undefined })
    r.warm()
    await r.settled()
    expect(r.state()).toBe("unavailable")
    expect(source.requests()).toBe(0)
    expect(await r.rerank("q", items)).toEqual(items)
  })

  test("a scoring error keeps the order", async () => {
    const r = await make(async () => ({ ...byLength, score: async () => Promise.reject(new Error("boom")) }))
    r.warm()
    await r.settled()
    expect(await r.rerank("q", items)).toEqual(items)
  })

  test("a scorer that never answers is abandoned at the time cap", async () => {
    const r = await make(async () => ({ ...byLength, score: () => new Promise<number[]>(() => {}) }), { capMs: 50 })
    r.warm()
    await r.settled()
    const started = performance.now()
    expect(await r.rerank("q", items)).toEqual(items)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test("a slow blocking scorer stops at the next batch and never returns a partial order", async () => {
    let batches = 0
    const r = await make(
      async () => ({
        ...byLength,
        score: async (_q, passages) => {
          batches++
          Bun.sleepSync(40)
          return passages.map((p) => p.length)
        },
      }),
      { capMs: 30 },
    )
    r.warm()
    await r.settled()
    const many = Array.from({ length: 10 }, (_, i) => ({ body: "x".repeat(i + 1), score: 10 - i }))
    expect(await r.rerank("q", many)).toEqual(many)
    await Bun.sleep(100)
    expect(batches).toBe(1)
  })

  test("the model is released when idle and loaded again on the next search", async () => {
    let loads = 0
    let disposed = 0
    const r = await make(async () => (loads++, { ...byLength, dispose: async () => void disposed++ }), { idleMs: 20 })
    r.warm()
    await r.settled()
    await Bun.sleep(80)
    expect(disposed).toBe(1)
    expect(r.state()).toBe("idle")
    expect((await r.rerank("q", items))[0]!.body).toBe("charlie")
    expect(loads).toBe(2)
  })
})

describe("model download", () => {
  test("a search never waits for the download", async () => {
    const dir = await tmp()
    const source = serve(() => new Response(new ReadableStream({ start() {} })))
    const r = createReranker({ dir, files, baseUrl: source.url, runtime: async () => async () => byLength, capMs: 5000 })
    r.warm()
    await Bun.sleep(50)
    const started = performance.now()
    expect(await r.rerank("q", items)).toEqual(items)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(r.state()).toBe("loading")
  })

  test("a search does not wait while another process holds the download lock", async () => {
    const source = serve(() => new Response(content))
    const r = createReranker({ dir: await tmp(), files, baseUrl: source.url, runtime: async () => async () => byLength, capMs: 5000 })
    const started = performance.now()
    expect(await r.rerank("q", items, () => new Promise<never>(() => {}))).toEqual(items)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test("a download that stalls is given up", async () => {
    const source = serve(() => new Response(new ReadableStream({ start() {} })))
    const dir = await tmp()
    const r = createReranker({ dir, files, baseUrl: source.url, runtime: async () => async () => byLength, downloadMs: 100 })
    r.warm()
    await r.settled()
    expect(r.state()).toBe("unavailable")
    expect(await fs.readdir(path.join(dir, "onnx"))).toEqual([])
  })

  test("verified files are stored and not fetched again", async () => {
    const dir = await tmp()
    const source = serve(() => new Response(content))
    const options = { dir, files, baseUrl: source.url, runtime: async () => async () => byLength }
    const first = createReranker(options)
    first.warm()
    await first.settled()
    expect(await fs.readFile(path.join(dir, "onnx/model.onnx"), "utf8")).toBe(content)
    expect(await fs.readFile(path.join(dir, "config.json"), "utf8")).toContain("xlm-roberta")
    const second = createReranker(options)
    second.warm()
    await second.settled()
    expect(source.requests()).toBe(1)
    expect(second.state()).toBe("ready")
  })

  for (const [name, response] of [
    ["a wrong checksum", () => new Response("tiny model BYTES")],
    ["a truncated file", () => new Response("tiny")],
    ["a missing file", () => new Response("no", { status: 404 })],
  ] as const) {
    test(`${name} leaves no model and no partial file`, async () => {
      const dir = await tmp()
      const r = createReranker({ dir, files, baseUrl: serve(response).url, runtime: async () => async () => byLength })
      r.warm()
      await r.settled()
      expect(r.state()).toBe("unavailable")
      expect(await fs.readdir(path.join(dir, "onnx"))).toEqual([])
      expect(await r.rerank("q", items)).toEqual(items)
    })
  }
})

describe("rerankPassage", () => {
  const deep = "Deploy notes for the billing service. " + "filler words here. ".repeat(60) + "The webhook secret rotates every ninety days. " + "more filler. ".repeat(30)

  test("a short body is scored whole", () => {
    expect(rerankPassage("short note", "note")).toBe("short note")
  })

  test("a long body keeps its head and the window that matches the query", () => {
    const passage = rerankPassage(deep, "how often does the webhook secret rotate")
    expect(passage.startsWith("Deploy notes for the billing service.")).toBe(true)
    expect(passage).toContain("webhook secret rotates every ninety days")
    expect(passage.length).toBeLessThanOrEqual(231)
  })

  test("a long body with no match is cut from the start", () => {
    expect(rerankPassage(deep, "zzz qqq")).toBe(deep.slice(0, 230))
  })
})
