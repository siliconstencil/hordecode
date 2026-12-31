// Fork delta: upstream 1.19.6 packages/core/src/skill/discovery.ts:113-119 keeps the
// per-index cache layout and <name>.md acceptance but ships no fixture-backed test in the
// vendored tree; this file pins that behavior with a local HTTP fixture.
import { describe, expect, beforeAll, afterAll } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Effect } from "effect"
import { Discovery } from "../../src/skill/discovery"
import { Global } from "@opencode-ai/core/global"
import { Filesystem } from "@/util/filesystem"
import { rm } from "fs/promises"
import path from "path"
import { testEffect } from "../lib/effect"
import { TestConsole } from "effect/testing"

let CLOUDFLARE_SKILLS_URL: string
let server: ReturnType<typeof Bun.serve>
let downloadCount = 0
let mutableVersion = "1"
let mutableContent = "# Old"
let mutableDownloadCount = 0
let mutableFiles = ["SKILL.md"]
const traversalIndexes = new Map<string, unknown>()
const traversalRequests: string[] = []

function traversalUrl(name: string, index: unknown) {
  traversalIndexes.set(name, index)
  return `http://localhost:${server.port}/traversal/${name}/`
}

const fixturePath = path.join(import.meta.dir, "../fixture/skills")
const cacheDir = path.join(Global.Path.cache, "skills")
let collisionDownloads = { a: 0, b: 0 }

function cacheRoot(url: string, name: string) {
  const base = url.endsWith("/") ? url : `${url}/`
  return path.join(cacheDir, Bun.hash(base).toString(16), name)
}
const it = testEffect(LayerNode.compile(LayerNode.group([Discovery.node, FSUtil.node])))

beforeAll(async () => {
  await rm(cacheDir, { recursive: true, force: true })

  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)

      if (url.pathname === "/mutable/index.json") {
        return Response.json({ skills: [{ name: "mutable", version: mutableVersion, files: mutableFiles }] })
      }
      if (url.pathname === "/mutable/mutable/SKILL.md") {
        mutableDownloadCount++
        return new Response(mutableContent)
      }
      if (url.pathname === "/mutable/mutable/old.md") return new Response("old reference")

      if (url.pathname === "/collision/a/index.json")
        return Response.json({ skills: [{ name: "shared", version: "1", files: ["SKILL.md"] }] })
      if (url.pathname === "/collision/a/shared/SKILL.md") {
        collisionDownloads.a++
        return new Response("# A")
      }
      if (url.pathname === "/collision/b/index.json")
        return Response.json({ skills: [{ name: "shared", version: "2", files: ["SKILL.md"] }] })
      if (url.pathname === "/collision/b/shared/SKILL.md") {
        collisionDownloads.b++
        return new Response("# B")
      }
      if (url.pathname === "/collision/named/index.json")
        return Response.json({ skills: [{ name: "named", version: "1", files: ["named.md"] }] })
      if (url.pathname === "/collision/named/named/named.md") return new Response("# Named")

      // crafted skill indexes used by the traversal tests
      if (url.pathname.startsWith("/traversal/")) {
        if (url.pathname.endsWith("/index.json")) {
          const name = url.pathname.split("/")[2] ?? ""
          return Response.json(traversalIndexes.get(name) ?? { skills: [] })
        }
        traversalRequests.push(url.pathname)
        return new Response(`remote ${url.pathname}`)
      }
      // a pre-fix traversal request escapes the /traversal/ prefix entirely
      if (url.pathname.includes("traversal-escape")) {
        traversalRequests.push(url.pathname)
        return new Response(`remote ${url.pathname}`)
      }

      // route /.well-known/skills/* to the fixture directory
      if (url.pathname.startsWith("/.well-known/skills/")) {
        const filePath = url.pathname.replace("/.well-known/skills/", "")
        const fullPath = path.join(fixturePath, filePath)

        if (await Filesystem.exists(fullPath)) {
          if (!fullPath.endsWith("index.json")) {
            downloadCount++
          }
          return new Response(Bun.file(fullPath))
        }
      }

      return new Response("Not Found", { status: 404 })
    },
  })

  CLOUDFLARE_SKILLS_URL = `http://localhost:${server.port}/.well-known/skills/`
})

afterAll(async () => {
  void server?.stop()
  await rm(cacheDir, { recursive: true, force: true })
})

describe("Discovery.pull", () => {
  it.live("downloads skills from cloudflare url", () =>
    Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      const dirs = yield* discovery.pull(CLOUDFLARE_SKILLS_URL)
      expect(dirs.length).toBeGreaterThan(0)
      for (const dir of dirs) {
        expect(dir).toStartWith(cacheDir)
        const md = path.join(dir, "SKILL.md")
        expect(yield* fsys.existsSafe(md)).toBe(true)
      }
    }),
  )

  it.live("url without trailing slash works", () =>
    Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      const dirs = yield* discovery.pull(CLOUDFLARE_SKILLS_URL.replace(/\/$/, ""))
      expect(dirs.length).toBeGreaterThan(0)
      for (const dir of dirs) {
        const md = path.join(dir, "SKILL.md")
        expect(yield* fsys.existsSafe(md)).toBe(true)
      }
    }),
  )

  it.live("returns empty array for invalid url", () =>
    Effect.gen(function* () {
      const discovery = yield* Discovery.Service
      const dirs = yield* discovery.pull(`http://localhost:${server.port}/invalid-url/`)
      expect(dirs).toEqual([])
    }),
  )

  it.live("returns empty array for non-json response", () =>
    Effect.gen(function* () {
      // any url not explicitly handled in server returns 404 text "Not Found"
      const discovery = yield* Discovery.Service
      const dirs = yield* discovery.pull(`http://localhost:${server.port}/some-other-path/`)
      expect(dirs).toEqual([])
    }),
  )

  it.live("downloads reference files alongside SKILL.md", () =>
    Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      const dirs = yield* discovery.pull(CLOUDFLARE_SKILLS_URL)
      // find a skill dir that should have reference files (e.g. agents-sdk)
      const agentsSdk = dirs.find((d) => d.endsWith(path.sep + "agents-sdk"))
      expect(agentsSdk).toBeDefined()
      if (agentsSdk) {
        const refs = path.join(agentsSdk, "references")
        expect(yield* fsys.existsSafe(path.join(agentsSdk, "SKILL.md"))).toBe(true)
        // agents-sdk has reference files per the index
        const refDir = yield* Effect.promise(() =>
          Array.fromAsync(new Bun.Glob("**/*.md").scan({ cwd: refs, onlyFiles: true })),
        )
        expect(refDir.length).toBeGreaterThan(0)
      }
    }),
  )

  it.live("caches downloaded files on second pull", () =>
    Effect.gen(function* () {
      // clear dir and downloadCount
      yield* Effect.promise(() => rm(cacheDir, { recursive: true, force: true }))
      downloadCount = 0
      const discovery = yield* Discovery.Service

      // first pull to populate cache
      const first = yield* discovery.pull(CLOUDFLARE_SKILLS_URL)
      expect(first.length).toBeGreaterThan(0)
      const firstCount = downloadCount
      expect(firstCount).toBeGreaterThan(0)

      // second pull should return same results from cache
      const second = yield* discovery.pull(CLOUDFLARE_SKILLS_URL)
      expect(second.length).toBe(first.length)
      expect(second.sort()).toEqual(first.sort())

      // second pull should NOT increment download count
      expect(downloadCount).toBe(firstCount)
    }),
  )

  it.live("refreshes a remote skill when its version changes", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => rm(cacheDir, { recursive: true, force: true }))
      mutableVersion = "1"
      mutableContent = "# Old"
      mutableDownloadCount = 0
      mutableFiles = ["SKILL.md", "old.md"]
      const discovery = yield* Discovery.Service
      const url = `http://localhost:${server.port}/mutable/`

      const first = yield* discovery.pull(url)
      expect(yield* Effect.promise(() => Bun.file(path.join(first[0], "SKILL.md")).text())).toBe("# Old")

      mutableVersion = "2"
      mutableContent = "# Partial"
      mutableFiles = ["SKILL.md", "missing.md"]
      const second = yield* discovery.pull(url)
      expect(yield* Effect.promise(() => Bun.file(path.join(second[0], "SKILL.md")).text())).toBe("# Old")
      expect(yield* Effect.promise(() => Bun.file(path.join(second[0], "old.md")).text())).toBe("old reference")

      mutableVersion = "3"
      mutableContent = "# New"
      mutableFiles = ["SKILL.md"]
      yield* discovery.pull(url)
      expect(yield* Effect.promise(() => Bun.file(path.join(second[0], "SKILL.md")).text())).toBe("# New")
      expect(yield* Effect.promise(() => Bun.file(path.join(second[0], "old.md")).exists())).toBe(false)
      expect(mutableDownloadCount).toBe(3)

      yield* discovery.pull(url)
      expect(mutableDownloadCount).toBe(3)
    }),
  )

  it.live("rejects a skill name that traverses outside the cache root", () =>
    Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      traversalRequests.length = 0
      const url = traversalUrl("name", { skills: [{ name: "../../traversal-escape-name", files: ["SKILL.md"] }] })

      const dirs = yield* discovery.pull(url)

      expect(dirs).toEqual([])
      expect(yield* fsys.existsSafe(path.join(Global.Path.cache, "traversal-escape-name"))).toBe(false)
      expect(traversalRequests).toEqual([])
      expect((yield* TestConsole.logLines).some((line) => typeof line === "string" && line.includes("unsafe name"))).toBe(true)
    }),
  )

  it.live("rejects skill files that escape the skill directory", () => {
    const skills = [
      { name: "leaky-dotdot", file: "../../../traversal-escape-dotdot.txt" },
      { name: "leaky-abs", file: "/traversal-escape-abs.txt" },
      { name: "leaky-backslash", file: "..\\..\\..\\traversal-escape-bs.txt" },
      { name: "leaky-encoded", file: "%2e%2e/%2e%2e/traversal-escape-enc.txt" },
    ]
    return Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      traversalRequests.length = 0
      const url = traversalUrl("files", {
        skills: skills.map((skill) => ({ name: skill.name, files: ["SKILL.md", skill.file] })),
      })

      const dirs = yield* discovery.pull(url)

      expect(dirs).toEqual([])
      for (const skill of skills) {
        expect(yield* fsys.existsSafe(cacheRoot(url, skill.name))).toBe(false)
        expect(yield* fsys.existsSafe(path.join(cacheRoot(url, skill.name), skill.file))).toBe(false)
      }
      expect(yield* fsys.existsSafe(path.join(Global.Path.cache, "traversal-escape-dotdot.txt"))).toBe(false)
      expect(yield* fsys.existsSafe(path.join(Global.Path.cache, "traversal-escape-bs.txt"))).toBe(false)
      expect(traversalRequests).toEqual([])
      expect((yield* TestConsole.logLines).some((line) => typeof line === "string" && line.includes("unsafe file"))).toBe(true)
    })
  })

  it.live("installs the good skill and skips unsafe neighbours in a mixed index", () =>
    Effect.gen(function* () {
      const fsys = yield* FSUtil.Service
      const discovery = yield* Discovery.Service
      traversalRequests.length = 0
      const url = traversalUrl("mixed", {
        skills: [
          { name: "../../traversal-escape-mixed", files: ["SKILL.md"] },
          { name: "leaky-mixed", files: ["SKILL.md", "../../../traversal-escape-mixed.txt"] },
          { name: "good", files: ["SKILL.md"] },
        ],
      })

      const dirs = yield* discovery.pull(url)

      expect(dirs).toEqual([cacheRoot(url, "good")])
      expect(yield* fsys.existsSafe(path.join(cacheRoot(url, "good"), "SKILL.md"))).toBe(true)
      expect(yield* fsys.existsSafe(path.join(cacheDir, "leaky-mixed"))).toBe(false)
      expect(yield* fsys.existsSafe(path.join(Global.Path.cache, "traversal-escape-mixed"))).toBe(false)
      expect(yield* fsys.existsSafe(path.join(Global.Path.cache, "traversal-escape-mixed.txt"))).toBe(false)
      expect(traversalRequests.every((request) => request.startsWith("/traversal/mixed/good/"))).toBe(true)
      const logs = yield* TestConsole.logLines
      expect(logs.some((line) => typeof line === "string" && line.includes("unsafe name"))).toBe(true)
      expect(logs.some((line) => typeof line === "string" && line.includes("unsafe file"))).toBe(true)
    }),
  )

  it.live("isolates the same skill name from different indexes", () =>
    Effect.gen(function* () {
      const discovery = yield* Discovery.Service
      collisionDownloads = { a: 0, b: 0 }
      const a = `http://localhost:${server.port}/collision/a/`
      const b = `http://localhost:${server.port}/collision/b/`

      const dirsA = yield* discovery.pull(a)
      const dirsB = yield* discovery.pull(b)

      expect(dirsA).toEqual([cacheRoot(a, "shared")])
      expect(dirsB).toEqual([cacheRoot(b, "shared")])
      expect(yield* Effect.promise(() => Bun.file(path.join(dirsA[0], "SKILL.md")).text())).toBe("# A")
      expect(yield* Effect.promise(() => Bun.file(path.join(dirsB[0], "SKILL.md")).text())).toBe("# B")

      const downloadsA = collisionDownloads.a
      const downloadsB = collisionDownloads.b
      yield* discovery.pull(a)
      yield* discovery.pull(b)
      expect(collisionDownloads.a).toBe(downloadsA)
      expect(collisionDownloads.b).toBe(downloadsB)
    }),
  )

  it.live("accepts a skill whose entry file is named after the skill", () =>
    Effect.gen(function* () {
      const discovery = yield* Discovery.Service
      const url = `http://localhost:${server.port}/collision/named/`
      const dirs = yield* discovery.pull(url)

      expect(dirs).toEqual([cacheRoot(url, "named")])
      expect(yield* Effect.promise(() => Bun.file(path.join(dirs[0], "named.md")).text())).toBe("# Named")
    }),
  )
})
