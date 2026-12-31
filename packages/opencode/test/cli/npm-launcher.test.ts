import { expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { tmpdir } from "../fixture/fixture"

const root = path.join(import.meta.dir, "../..")

// npm 12 runs no install script by default: the commands must work with the files that npm unpacks.
// publish.ts writes the launcher the same way; its header pattern is read from there.
test.skipIf(process.platform === "win32")("the published command finds the platform package without postinstall", async () => {
  await using tmp = await tmpdir()
  const pattern = (await Bun.file(path.join(root, "script/publish.ts")).text()).match(/const esmHeader = \/(.+)\/\n/)![1]
  const source = await Bun.file(path.join(root, "bin/hordecode")).text()
  const launcher = source.replace(new RegExp(pattern), "")
  expect(launcher).not.toContain("import.meta")

  const modules = path.join(tmp.path, "node_modules")
  const name = `hordecode-${process.platform}-${process.arch}`
  await fs.mkdir(path.join(modules, "hordecode/bin"), { recursive: true })
  await fs.writeFile(path.join(modules, "hordecode/package.json"), JSON.stringify({ name: "hordecode", version: "0.0.0" }))
  await fs.writeFile(path.join(modules, "hordecode/bin/horde.exe"), launcher, { mode: 0o755 })
  for (const suffix of ["", "-baseline", "-musl", "-baseline-musl"]) {
    await fs.mkdir(path.join(modules, name + suffix, "bin"), { recursive: true })
    await fs.writeFile(path.join(modules, name + suffix, "bin/hordecode"), '#!/bin/sh\necho "ran $1"\nexit 7\n', { mode: 0o755 })
  }
  await fs.symlink(path.join(modules, "hordecode/bin/horde.exe"), path.join(tmp.path, "horde"))

  const proc = Bun.spawn([path.join(tmp.path, "horde"), "--version"], { stdout: "pipe", stderr: "pipe" })
  expect(await new Response(proc.stdout).text()).toBe("ran --version\n")
  expect(await proc.exited).toBe(7)
})
