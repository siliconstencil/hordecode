import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ensureModel, setModelNotice, type ModelSpec } from "./model-files"

const big = "model weights"
const small = '{"a":1}'
const spec: ModelSpec = {
  repo: "Org/tiny",
  revision: "abc123",
  files: [
    { name: "onnx/model.onnx", bytes: big.length, sha256: createHash("sha256").update(big).digest("hex") },
    { name: "config.json", bytes: small.length, gitSha1: createHash("sha1").update(`blob ${small.length}\0${small}`).digest("hex") },
  ],
}

const roots: string[] = []
const tmp = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "model-files-"))
  roots.push(dir)
  return dir
}
const servers: { stop: (force?: boolean) => unknown }[] = []
afterEach(async () => {
  setModelNotice()
  for (const server of servers.splice(0)) server.stop(true)
  for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

// Counts every request and serves the right bytes unless told otherwise.
const source = (override?: (name: string) => Response | undefined) => {
  const requests: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const name = new URL(request.url).pathname.split("/resolve/abc123/")[1]!
      requests.push(name)
      return override?.(name) ?? new Response(name === "config.json" ? small : big)
    },
  })
  servers.push(server)
  return { baseUrl: `http://localhost:${server.port}/Org/tiny`, requests }
}

const write = async (dir: string, name: string, content: string) => {
  await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
  await fs.writeFile(path.join(dir, name), content)
}
const read = (dir: string, name: string) => fs.readFile(path.join(dir, name), "utf8")
const partials = async (dir: string) => (await fs.readdir(path.join(dir, "onnx"))).filter((n) => n.includes(".partial"))
const run = (dir: string, baseUrl: string, others: string[] = []) =>
  ensureModel(spec, { dir, baseUrl, others: (file) => others.map((root) => path.join(root, file.name)) })

describe("ensureModel", () => {
  test("files present and matching: no request", async () => {
    const dir = await tmp()
    const hub = source()
    await write(dir, "onnx/model.onnx", big)
    await write(dir, "config.json", small)
    await run(dir, hub.baseUrl)
    await run(dir, hub.baseUrl)
    expect(hub.requests).toEqual([])
  })

  test("missing files: one request each, then none", async () => {
    const dir = await tmp()
    const hub = source()
    await run(dir, hub.baseUrl)
    await run(dir, hub.baseUrl)
    expect(hub.requests).toEqual(["onnx/model.onnx", "config.json"])
    expect(await read(dir, "onnx/model.onnx")).toBe(big)
  })

  test("a file with the right size and wrong content is downloaded once more", async () => {
    const dir = await tmp()
    const hub = source()
    await run(dir, hub.baseUrl)
    await Bun.sleep(5)
    await write(dir, "onnx/model.onnx", "x".repeat(big.length))
    await run(dir, hub.baseUrl)
    await run(dir, hub.baseUrl)
    expect(hub.requests).toEqual(["onnx/model.onnx", "config.json", "onnx/model.onnx"])
    expect(await read(dir, "onnx/model.onnx")).toBe(big)
  })

  test("a partial left by an ended process is removed and the file downloaded again", async () => {
    const dir = await tmp()
    const hub = source()
    await write(dir, "onnx/model.onnx.partial-999999999", big.slice(0, 3))
    await write(dir, "config.json", small)
    await run(dir, hub.baseUrl)
    expect(hub.requests).toEqual(["onnx/model.onnx"])
    expect(await partials(dir)).toEqual([])
  })

  test("a matching copy elsewhere on the system is used without a request", async () => {
    const dir = await tmp()
    const other = await tmp()
    const hub = source()
    await write(other, "onnx/model.onnx", big)
    await write(other, "config.json", small)
    await run(dir, hub.baseUrl, [other])
    expect(hub.requests).toEqual([])
    expect(await read(dir, "onnx/model.onnx")).toBe(big)
  })

  test("a copy elsewhere that does not match is left alone and not used", async () => {
    const dir = await tmp()
    const other = await tmp()
    const hub = source()
    await write(other, "onnx/model.onnx", "x".repeat(big.length))
    await run(dir, hub.baseUrl, [other])
    expect(hub.requests).toEqual(["onnx/model.onnx", "config.json"])
    expect(await read(other, "onnx/model.onnx")).toBe("x".repeat(big.length))
  })

  test("a download that fails the checksum is tried twice, keeps the old file and leaves no partial", async () => {
    const dir = await tmp()
    const hub = source(() => new Response("y".repeat(big.length)))
    await write(dir, "onnx/model.onnx", "old")
    const notes: string[] = []
    setModelNotice((message) => notes.push(message))
    await expect(run(dir, hub.baseUrl)).rejects.toThrow("checksum mismatch")
    expect(hub.requests).toEqual(["onnx/model.onnx", "onnx/model.onnx"])
    expect(await read(dir, "onnx/model.onnx")).toBe("old")
    expect(await partials(dir)).toEqual([])
    expect(notes).toHaveLength(2)
    expect(notes[0]).toContain("Downloading")
    expect(notes[1]).toContain("failed")
  })

  test("a server error is tried twice", async () => {
    const dir = await tmp()
    const hub = source(() => new Response("no", { status: 500 }))
    await expect(run(dir, hub.baseUrl)).rejects.toThrow("status 500")
    expect(hub.requests).toHaveLength(2)
  })
})
