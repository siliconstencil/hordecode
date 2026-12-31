import { expect, test } from "bun:test"
import { chmod, link, lstat, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import * as Filesystem from "@opencode-ai/core/util/filesystem"

const folder = () => mkdtemp(path.join(tmpdir(), "fs-write-"))

test("a reader never sees a settings file empty or half written", async () => {
  const dir = await folder()
  const file = path.join(dir, "hordecode.json")
  const text = (n: number) => JSON.stringify({ n, fill: "x".repeat(3_000_000) })
  await writeFile(file, text(0))
  // A new inode: the text was put beside the file and renamed over it, never written into it.
  const before = (await stat(file)).ino
  await Filesystem.write(file, text(0))
  expect((await stat(file)).ino).not.toBe(before)
  let done = false
  const seen: number[] = []
  const reader = (async () => {
    while (!done) seen.push((await readFile(file)).length)
  })()
  for (let n = 1; n < 20; n++) await Filesystem.write(file, text(n))
  done = true
  await reader
  expect(Math.min(...seen)).toBeGreaterThan(3_000_000)
  expect(await readdir(dir)).toEqual(["hordecode.json"])
})

test("a new file, its folders and a link to a missing file are made; nothing is left beside them", async () => {
  const dir = await folder()
  const file = path.join(dir, "a/b/new.json")
  await Filesystem.write(file, "new", 0o600)
  expect(await readFile(file, "utf8")).toBe("new")
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readdir(path.dirname(file))).toEqual(["new.json"])
  const soft = path.join(dir, "soft.json")
  await symlink(path.join(dir, "later.json"), soft)
  await Filesystem.write(soft, "through")
  expect(await readFile(path.join(dir, "later.json"), "utf8")).toBe("through")
  expect((await lstat(soft)).isSymbolicLink()).toBe(true)
})

test("the mode, a symbolic link and a hard link of the file stay", async () => {
  const dir = await folder()
  const [file, soft, hard] = ["real.json", "soft.json", "hard.json"].map((name) => path.join(dir, name)) as [string, string, string]
  await writeFile(file, "old")
  await chmod(file, 0o600)
  await symlink(file, soft)
  await Filesystem.write(soft, "one")
  expect((await lstat(soft)).isSymbolicLink()).toBe(true)
  expect(await readFile(file, "utf8")).toBe("one")
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  await link(file, hard)
  await Filesystem.write(file, "two")
  expect(await readFile(hard, "utf8")).toBe("two")
})

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a read-only file is refused, a folder that takes no new file still works", async () => {
  const dir = await folder()
  const file = path.join(dir, "a.json")
  await writeFile(file, "old")
  await chmod(file, 0o400)
  await expect(Filesystem.write(file, "new")).rejects.toThrow()
  expect(await readFile(file, "utf8")).toBe("old")
  await chmod(file, 0o600)
  await chmod(dir, 0o500)
  await Filesystem.write(file, "new")
  await chmod(dir, 0o700)
  expect(await readFile(file, "utf8")).toBe("new")
})
