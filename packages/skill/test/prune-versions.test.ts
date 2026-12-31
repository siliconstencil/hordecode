import { afterAll, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import os from "os"
import { Effect, Option } from "effect"
import { markVersionUsed, pruneStaleVersions } from "../src/prune"
import { extractBuiltinBundle, builtinSkillRoot } from "../src/builtin/extract"
import { extractHarnessBundle } from "../src/harness/extract"
import { extractResearchBundle } from "../src/research/extract"
import { Path as GlobalPath } from "@opencode-ai/global"

const base = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), "prune-test-"))
afterAll(() => fs.rm(base, { recursive: true, force: true }))

const T0 = Date.parse("2026-01-01T00:00:00Z") / 1000

async function version(parent: string, name: string, age: number, opts: { edited?: boolean; marker?: boolean } = {}) {
  const dir = path.join(parent, name)
  await fs.mkdir(path.join(dir, "skills", "a"), { recursive: true })
  const file = path.join(dir, "skills", "a", "SKILL.md")
  await fs.writeFile(file, "x")
  await fs.utimes(file, T0 + age, T0 + age)
  if (opts.marker !== false) {
    const marker = path.join(dir, ".extracted-abc")
    await fs.writeFile(marker, name)
    await fs.utimes(marker, T0 + age, T0 + age)
  }
  if (opts.edited) await fs.utimes(file, T0 + age + 100, T0 + age + 100)
  return dir
}

const exists = (p: string) =>
  fs.lstat(p).then(
    () => true,
    () => false,
  )

async function fresh() {
  return fs.mkdtemp(path.join(base, "root-"))
}

describe("pruneStaleVersions", () => {
  test("removes stale versions, keeps current, local, newest other, non-version names, files and symlinks", async () => {
    const parent = await fresh()
    await version(parent, "0.1.5", 1)
    await version(parent, "0.1.6", 2)
    await version(parent, "0.1.7", 3)
    await version(parent, "0.1.8-rc3", 4)
    await version(parent, "0.1.9", 5)
    await version(parent, "local", 6)
    await version(parent, "notes", 7)
    await fs.writeFile(path.join(parent, "0.0.1"), "a file named like a version")
    const outside = await fresh()
    await fs.symlink(outside, path.join(parent, "0.0.2"))
    await pruneStaleVersions(parent, "0.1.9")
    expect(await exists(path.join(parent, "0.1.5"))).toBe(false)
    expect(await exists(path.join(parent, "0.1.6"))).toBe(false)
    expect(await exists(path.join(parent, "0.1.7"))).toBe(false)
    expect(await exists(path.join(parent, "0.1.8-rc3"))).toBe(true)
    expect(await exists(path.join(parent, "0.1.9"))).toBe(true)
    expect(await exists(path.join(parent, "local"))).toBe(true)
    expect(await exists(path.join(parent, "notes"))).toBe(true)
    expect(await exists(path.join(parent, "0.0.1"))).toBe(true)
    expect((await fs.lstat(path.join(parent, "0.0.2"))).isSymbolicLink()).toBe(true)
    expect(await exists(outside)).toBe(true)
  })

  test("three versions open at once keep their folders; one unused for two days goes", async () => {
    const parent = await fresh()
    const [oldest, middle, idle] = [
      await version(parent, "0.1.5", 1),
      await version(parent, "0.1.6", 3),
      await version(parent, "0.1.4", 2),
    ]
    await markVersionUsed(oldest)
    await markVersionUsed(middle)
    await markVersionUsed(idle)
    const past = Date.now() / 1000 - 49 * 3600
    await fs.utimes(path.join(idle, ".used"), past, past)
    await pruneStaleVersions(parent, "0.1.7")
    expect(await exists(oldest)).toBe(true)
    expect(await exists(middle)).toBe(true)
    expect(await exists(idle)).toBe(false)
  })

  test("newest other version is chosen by marker mtime, not by version order", async () => {
    const parent = await fresh()
    await version(parent, "0.1.7", 50)
    await version(parent, "0.1.6", 10)
    await pruneStaleVersions(parent, "0.1.8")
    expect(await exists(path.join(parent, "0.1.7"))).toBe(true)
    expect(await exists(path.join(parent, "0.1.6"))).toBe(false)
  })

  test("a version dir without a marker is never removed and never takes the rollback slot", async () => {
    const parent = await fresh()
    await version(parent, "0.1.3", 1)
    const bare = await version(parent, "0.1.4", 9, { marker: false })
    await fs.utimes(bare, T0 + 9, T0 + 9)
    const older = await version(parent, "0.1.2", 2, { marker: false })
    await fs.utimes(older, T0 + 2, T0 + 2)
    await pruneStaleVersions(parent, "0.1.8")
    expect(await exists(bare)).toBe(true)
    expect(await exists(older)).toBe(true)
    expect(await exists(path.join(parent, "0.1.3"))).toBe(true)
  })

  test("a dev build (current is not a version) never prunes", async () => {
    const parent = await fresh()
    await version(parent, "0.1.5", 1)
    await version(parent, "0.1.6", 2)
    await version(parent, "0.1.7", 3)
    await pruneStaleVersions(parent, "local")
    expect(await exists(path.join(parent, "0.1.5"))).toBe(true)
    expect(await exists(path.join(parent, "0.1.6"))).toBe(true)
    expect(await exists(path.join(parent, "0.1.7"))).toBe(true)
  })

  test("keeps a stale dir holding a file edited after its marker", async () => {
    const parent = await fresh()
    const edited = await version(parent, "0.1.3", 1, { edited: true })
    await version(parent, "0.1.4", 2)
    await version(parent, "0.1.5", 3)
    await pruneStaleVersions(parent, "0.1.8")
    expect(await exists(edited)).toBe(true)
    expect(await exists(path.join(parent, "0.1.4"))).toBe(false)
    expect(await exists(path.join(parent, "0.1.5"))).toBe(true)
  })

  test("a missing parent or an unreadable entry never throws", async () => {
    await pruneStaleVersions(path.join(base, "does-not-exist"), "0.1.8")
    const parent = await fresh()
    await version(parent, "0.1.1", 1)
    await pruneStaleVersions(parent, "0.1.8")
  })
})

describe("extraction triggers pruning only when it extracts", () => {
  function stubFs() {
    const files = new Set<string>()
    const fsys = {
      existsSafe: (p: string) => Effect.succeed(files.has(p)),
      stat: () => Effect.succeed({ type: "File", size: 0n, mtime: Option.some(new Date(0)), ino: Option.some(1) }),
      readFileString: () => Effect.succeed(""),
      writeWithDirs: (p: string) => {
        files.add(p)
        return Effect.void
      },
    }
    return fsys as never
  }

  // Tests run as the dev build (InstallationVersion "local"), which never prunes; the release-version
  // path is covered by the pruneStaleVersions tests above and by the RC install check.
  test("a dev build extracting builtin, harness and research leaves installed versions alone", async () => {
    const data = GlobalPath.data
    const roots = [
      [path.join(data, "builtin_skills"), extractBuiltinBundle],
      [path.join(data, "harness"), extractHarnessBundle],
      [path.join(data, "research"), extractResearchBundle],
    ] as const
    for (const [parent, extract] of roots) {
      await fs.rm(parent, { recursive: true, force: true })
      await version(parent, "0.0.1", 1)
      await version(parent, "0.0.2", 2)
      await version(parent, "0.0.3", 3)
      const fsys = stubFs()
      await Effect.runPromise((extract as typeof extractBuiltinBundle)(fsys))
      expect(await exists(path.join(parent, "0.0.1"))).toBe(true)
      expect(await exists(path.join(parent, "0.0.2"))).toBe(true)
      expect(await exists(path.join(parent, "0.0.3"))).toBe(true)
    }
  })

  test("a failing prune does not fail extraction", async () => {
    const parent = path.dirname(path.dirname(builtinSkillRoot()))
    await fs.rm(parent, { recursive: true, force: true })
    await fs.mkdir(path.dirname(parent), { recursive: true })
    await fs.writeFile(parent, "a file where the parent dir should be")
    await Effect.runPromise(extractBuiltinBundle(stubFs()))
    await fs.rm(parent, { force: true })
  })
})
