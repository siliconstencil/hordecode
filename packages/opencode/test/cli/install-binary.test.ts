import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import { lstatSync, readlinkSync } from "fs"
import os from "os"
import path from "path"

// The repository installer with `--binary`, run under a stand-in `uname` so each OS branch runs here.
const script = path.join(__dirname, "../../../../install")

async function install(osName: string, pre?: (bin: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "install-binary-"))
  const home = path.join(root, "home")
  const fake = path.join(root, "fakebin")
  await fs.mkdir(home, { recursive: true })
  await fs.mkdir(fake, { recursive: true })
  await fs.writeFile(
    path.join(fake, "uname"),
    `#!/bin/sh\nif [ "$1" = "-s" ]; then echo "${osName}"; else exec /usr/bin/uname "$@"; fi\n`,
    { mode: 0o755 },
  )
  const binary = path.join(root, "dist", "hordecode-built")
  await fs.mkdir(path.dirname(binary), { recursive: true })
  await fs.writeFile(binary, "new-binary", { mode: 0o755 })
  const bin = path.join(home, ".hordecode", "bin")
  if (pre) {
    await fs.mkdir(bin, { recursive: true })
    await pre(bin)
  }
  const proc = Bun.spawn(["bash", script, "--binary", binary, "--no-modify-path"], {
    env: {
      PATH: `${fake}:/usr/bin:/bin`,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      ZDOTDIR: home,
      SHELL: "/bin/bash",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const code = await proc.exited
  return { code, bin, err: await new Response(proc.stderr).text() }
}

describe("install --binary", () => {
  test("Windows (Git Bash) writes hordecode.exe and horde.exe", async () => {
    const { code, bin, err } = await install("MINGW64_NT-10.0-19045")
    expect([code, err]).toEqual([0, ""])
    expect(await fs.readFile(path.join(bin, "hordecode.exe"), "utf8")).toBe("new-binary")
    expect(await fs.readFile(path.join(bin, "horde.exe"), "utf8")).toBe("new-binary")
    expect(lstatSync(path.join(bin, "horde.exe")).isSymbolicLink()).toBe(false)
    expect((await fs.readdir(bin)).sort()).toEqual(["horde.exe", "hordecode.exe"])
  })

  test("macOS replaces the binary with a new file, not in place", async () => {
    let before = 0
    const { code, bin } = await install("Darwin", async (dir) => {
      await fs.writeFile(path.join(dir, "hordecode"), "old-binary", { mode: 0o755 })
      before = (await fs.stat(path.join(dir, "hordecode"))).ino
    })
    expect(code).toBe(0)
    const target = path.join(bin, "hordecode")
    expect(await fs.readFile(target, "utf8")).toBe("new-binary")
    expect((await fs.stat(target)).ino).not.toBe(before)
    expect(readlinkSync(path.join(bin, "horde"))).toBe("hordecode")
    expect((await fs.readdir(bin)).sort()).toEqual(["horde", "hordecode"])
  })

  test("Linux keeps the hordecode binary and the horde link", async () => {
    const { code, bin } = await install("Linux")
    expect(code).toBe(0)
    expect((await fs.stat(path.join(bin, "hordecode"))).mode & 0o777).toBe(0o755)
    expect(readlinkSync(path.join(bin, "horde"))).toBe("hordecode")
  })
})
