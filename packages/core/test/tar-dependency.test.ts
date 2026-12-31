import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// Plugins and provider packages are unpacked by pacote, so the tests go through pacote and not through tar alone:
// tar 8 fixes a symlink advisory (GHSA-mhqm-9wj8-w7r4) but breaks pacote 21, and pacote drops every link entry itself.
type Pacote = { extract: (spec: string, dest: string, options: { cache: string }) => Promise<unknown> }

function loadPacote(): { pacote: Pacote; tarVersion: string } {
  const file = createRequire(Bun.resolveSync("@npmcli/arborist", import.meta.dir)).resolve("pacote")
  const require = createRequire(file)
  return { pacote: require(file) as Pacote, tarVersion: require("tar/package.json").version }
}

type Entry = { name: string; type: "0" | "2" | "5"; link?: string; data?: string }

function header(entry: Entry): Buffer {
  const size = entry.data?.length ?? 0
  const block = Buffer.alloc(512, 0)
  block.write(entry.name, 0, 100, "utf8")
  block.write("0000644\0", 100, 8, "ascii")
  block.write("0000000\0", 108, 8, "ascii")
  block.write("0000000\0", 116, 8, "ascii")
  block.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii")
  block.write("00000000000\0", 136, 12, "ascii")
  block.fill(0x20, 148, 156)
  block.write(entry.type, 156, 1, "ascii")
  if (entry.link) block.write(entry.link, 157, 100, "utf8")
  block.write("ustar\0", 257, 6, "ascii")
  block.write("00", 263, 2, "ascii")
  let sum = 0
  for (const byte of block) sum += byte
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii")
  return block
}

function archive(entries: Entry[]): Buffer {
  const parts: Buffer[] = []
  for (const entry of entries) {
    parts.push(header(entry))
    if (entry.data) {
      const data = Buffer.from(entry.data)
      parts.push(data, Buffer.alloc((512 - (data.length % 512)) % 512, 0))
    }
  }
  parts.push(Buffer.alloc(1024, 0))
  return Buffer.concat(parts)
}

async function extract(entries: Entry[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar-dependency-"))
  const out = path.join(dir, "out")
  fs.writeFileSync(path.join(dir, "secret.txt"), "secret")
  fs.writeFileSync(path.join(dir, "pkg.tgz"), Bun.gzipSync(new Uint8Array(archive(entries))))
  await loadPacote().pacote.extract(`file:${path.join(dir, "pkg.tgz")}`, out, { cache: path.join(dir, "cache") })
  return { dir, out }
}

const manifest: Entry = { name: "package/package.json", type: "0", data: '{"name":"x","version":"1.0.0"}' }

test("a package is unpacked with its files", async () => {
  const { dir, out } = await extract([manifest, { name: "package/lib/index.js", type: "0", data: "module.exports = 1" }])
  try {
    expect(fs.readFileSync(path.join(out, "lib/index.js"), "utf8")).toBe("module.exports = 1")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a link chain in a package reaches nothing outside its folder", async () => {
  const { dir, out } = await extract([
    manifest,
    { name: "package/s1", type: "2", link: "." },
    { name: "package/s2", type: "2", link: "s1/.." },
    { name: "package/leak", type: "2", link: "s1/../secret.txt" },
    { name: "package/s2/pwn.txt", type: "0", data: "pwned" },
  ])
  try {
    expect(fs.existsSync(path.join(dir, "pwn.txt"))).toBe(false)
    expect(fs.existsSync(path.join(out, "leak"))).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("tar is past the endless input advisory GHSA-23hp-3jrh-7fpw (7.5.19)", () => {
  expect(Bun.semver.satisfies(loadPacote().tarVersion, ">=7.5.19")).toBe(true)
})
