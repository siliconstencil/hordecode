import { describe, expect, test } from "bun:test"
import { Effect, FileSystem, Layer, Logger, References } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import type { PlatformError, SystemErrorTag } from "effect/PlatformError"
import { systemError } from "effect/PlatformError"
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

  it(
    "keeps a symlinked target as a symlink and writes through it",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const real = path.join(dir, "real.md")
      const link = path.join(dir, "link.md")
      yield* Effect.promise(() => fs.writeFile(real, "old content"))
      yield* Effect.promise(() => fs.symlink("real.md", link))

      yield* fsutil.writeWithDirs(link, "new content")

      expect((yield* Effect.promise(() => fs.lstat(link))).isSymbolicLink()).toBe(true)
      expect(yield* Effect.promise(() => fs.readlink(link))).toBe("real.md")
      expect(yield* Effect.promise(() => fs.readFile(real, "utf-8"))).toBe("new content")
      expect((yield* Effect.promise(() => fs.readdir(dir))).sort()).toEqual(["link.md", "real.md"])
    }),
  )

  it(
    "writes a file with more than one hard link in place",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const first = path.join(dir, "first.md")
      const second = path.join(dir, "second.md")
      yield* Effect.promise(() => fs.writeFile(first, "old content"))
      yield* Effect.promise(() => fs.link(first, second))

      yield* fsutil.writeWithDirs(first, "new content")

      expect(yield* Effect.promise(() => fs.readFile(first, "utf-8"))).toBe("new content")
      expect(yield* Effect.promise(() => fs.readFile(second, "utf-8"))).toBe("new content")
      const [a, b] = yield* Effect.promise(() => Promise.all([fs.stat(first), fs.stat(second)]))
      expect(a.ino).toBe(b.ino)
      expect(a.nlink).toBe(2)
      expect((yield* Effect.promise(() => fs.readdir(dir))).sort()).toEqual(["first.md", "second.md"])
    }),
  )

  it(
    "writeJson writes through the atomic path",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "data.json")

      yield* fsutil.writeJson(target, { keep: true })

      expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe(JSON.stringify({ keep: true }, null, 2))
      expect(yield* Effect.promise(() => fs.readdir(dir))).toEqual(["data.json"])
    }),
  )

  test("writeJson leaves the target intact when the write fails", async () => {
    const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? core, "w0c-json-"))
    const target = path.join(dir, "data.json")
    await fs.writeFile(target, '{"keep":true}')

    const proc = Bun.spawn(
      ["bash", "-c", `trap '' XFSZ; ulimit -f 0; "${process.execPath}" run "${fixture}" "${target}" json`],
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
    expect(await fs.readFile(target, "utf-8")).toBe('{"keep":true}')
    expect(await fs.readdir(dir)).toEqual(["data.json"])
  })

  test("a failed write names the target and the space reason", async () => {
    const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? core, "w0c-reason-"))
    const target = path.join(dir, "report.md")
    await fs.writeFile(target, "old content")

    const proc = Bun.spawn(
      ["bash", "-c", `trap '' XFSZ; ulimit -f 0; "${process.execPath}" run "${fixture}" "${target}"`],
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
    expect(out).toContain("file too large")
    expect(out).toContain(target)
    expect(out).not.toContain(".tmp")
  })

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

const renameError = (code: string, tag: SystemErrorTag) =>
  systemError({
    _tag: tag,
    module: "FileSystem",
    method: "rename",
    syscall: "rename",
    cause: Object.assign(new Error(`${code}: rename refused`), { code }),
  })

const withRename = (rename: (from: string, to: string) => Effect.Effect<void, PlatformError>) =>
  LayerNode.compile(LayerNode.group([FSUtil.node, LayerNodePlatform.filesystem]), [
    [
      LayerNodePlatform.filesystem,
      Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const filesys = yield* FileSystem.FileSystem
          return { ...filesys, rename }
        }),
      ).pipe(Layer.provide(NodeFileSystem.layer)),
    ],
  ])

describe("writeWithDirs rename fallback", () => {
  for (const [code, tag] of [
    ["EPERM", "PermissionDenied"],
    ["EACCES", "PermissionDenied"],
    ["EBUSY", "Busy"],
  ] as const) {
    const { effect: itHeld } = testEffect(withRename(() => Effect.fail(renameError(code, tag))))
    itHeld(
      `writes in place when the rename fails with ${code}`,
      Effect.gen(function* () {
        const fsutil = yield* FSUtil.Service
        const filesys = yield* FileSystem.FileSystem
        const dir = yield* filesys.makeTempDirectoryScoped()
        const target = path.join(dir, "held.md")
        yield* Effect.promise(() => fs.writeFile(target, "old content"))

        yield* fsutil.writeWithDirs(target, "new content")

        expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe("new content")
        expect(yield* Effect.promise(() => fs.readdir(dir))).toEqual(["held.md"])
      }),
    )
  }

  const { effect: itOther } = testEffect(withRename(() => Effect.fail(renameError("EIO", "Unknown"))))
  itOther(
    "re-raises another rename error and keeps the target",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "held.md")
      yield* Effect.promise(() => fs.writeFile(target, "old content"))

      const exit = yield* fsutil.writeWithDirs(target, "new content").pipe(Effect.exit)

      expect(exit._tag).toBe("Failure")
      expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe("old content")
      expect(yield* Effect.promise(() => fs.readdir(dir))).toEqual(["held.md"])
    }),
  )
})

const collectLogs = () => {
  const entries: { message: string; annotations: Record<string, unknown> }[] = []
  const logger = Logger.make((opts) => {
    entries.push({
      message: String(opts.message),
      annotations: opts.fiber.getRef(References.CurrentLogAnnotations),
    })
    return Effect.void
  })
  return { entries, layer: Logger.layer([logger], { mergeWithExisting: false }) }
}

const fallbackWarnings = <T extends { message: string }>(entries: T[]) =>
  entries.filter((entry) => entry.message.includes("non-atomic fallback"))

describe("writeWithDirs fallback warning", () => {
  const { effect: itHeld } = testEffect(withRename(() => Effect.fail(renameError("EPERM", "PermissionDenied"))))
  itHeld(
    "warns once when the rename is refused and the target is written in place",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "held.md")
      yield* Effect.promise(() => fs.writeFile(target, "old content"))
      const { entries, layer } = collectLogs()

      yield* fsutil.writeWithDirs(target, "new content").pipe(Effect.provide(layer))

      const warnings = fallbackWarnings(entries)
      expect(warnings.length).toBe(1)
      expect(warnings[0]!.annotations.path).toBe(target)
      expect(warnings[0]!.annotations.code).toBe("EPERM")
    }),
  )

  const { effect: itNormal } = testEffect(live)
  itNormal(
    "does not warn on the normal path",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "plain.md")
      const { entries, layer } = collectLogs()

      yield* fsutil.writeWithDirs(target, "new content").pipe(Effect.provide(layer))

      expect(fallbackWarnings(entries).length).toBe(0)
    }),
  )

  const { effect: itLate } = testEffect(
    withRename((_from, to) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => fs.writeFile(to, "late content"))
        return yield* Effect.fail(renameError("EPERM", "PermissionDenied"))
      }),
    ),
  )
  itLate(
    "falls back when the target appears after the first stat",
    Effect.gen(function* () {
      const fsutil = yield* FSUtil.Service
      const filesys = yield* FileSystem.FileSystem
      const dir = yield* filesys.makeTempDirectoryScoped()
      const target = path.join(dir, "late.md")

      yield* fsutil.writeWithDirs(target, "new content")

      expect(yield* Effect.promise(() => fs.readFile(target, "utf-8"))).toBe("new content")
    }),
  )
})
