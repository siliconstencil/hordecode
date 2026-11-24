import { describe, expect, test } from "bun:test"
import { Effect, FileSystem } from "effect"
import fs from "fs/promises"
import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { LayerNodePlatform } from "@opencode-ai/core/effect/app-node-platform"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { testEffect } from "../lib/effect"

const live = LayerNode.compile(LayerNode.group([FSUtil.node, LayerNodePlatform.filesystem]))
const { effect: it } = testEffect(live)

const core = path.join(import.meta.dir, "..", "..")
const fixture = path.join(core, "test", "fixture", "fs-write-limit.ts")

describe("FSUtil.writeWithDirs", () => {
  it(
    "writes the content and leaves no temporary file behind",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "note.md")

      yield* fsutil.writeWithDirs(target, "hello")

      expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe("hello")
      expect(yield* Effect.promise(() => fs.readdir(dir))).toEqual(["note.md"])
    }),
  )

  it(
    "keeps the mode of an existing file",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "secret.md")
      yield* Effect.promise(() => fs.writeFile(target, "old", { mode: 0o600 }))

      yield* fsutil.writeWithDirs(target, "new")

      const info = yield* Effect.promise(() => fs.stat(target))
      expect(info.mode & 0o777).toBe(0o600)
    }),
  )

  it(
    "a write to a read-only file fails and leaves the content",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "readonly.md")
      yield* Effect.promise(() => fs.writeFile(target, "old content"))
      yield* Effect.promise(() => fs.chmod(target, 0o444))

      const exit = yield* fsutil.writeWithDirs(target, "new").pipe(Effect.exit)

      expect(exit._tag).toBe("Failure")
      expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe("old content")
      yield* Effect.promise(() => fs.chmod(target, 0o644))
    }),
  )

  test("a failed write leaves the target file unchanged", async () => {
    const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? core, "w0b-write-"))
    const target = path.join(dir, "report.md")
    await fs.writeFile(target, "old content")

    const proc = Bun.spawn(
      [
        "bash",
        "-c",
        `trap '' XFSZ; ulimit -f 0; "${process.execPath}" run "${fixture}" "${target}"`,
      ],
      {
        cwd: core,
        env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_DIR: "0" },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [out, , code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ])

    expect(out).toContain("FAILED")
    expect(code).toBe(0)
    expect(await fs.readFile(target, "utf-8")).toBe("old content")
    expect(await fs.readdir(dir)).toEqual(["report.md"])
  })
})
