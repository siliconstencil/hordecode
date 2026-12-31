import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const start = createRequire(Bun.resolveSync("@solidjs/start", import.meta.dir))
const vite = await import(start.resolve("vite"))

async function withServer(run: (url: string) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-dependency-"))
  try {
    fs.writeFileSync(path.join(root, "index.html"), "<html><body>ok</body></html>")
    fs.writeFileSync(path.join(root, ".env"), "SECRET=leak-me\n")
    fs.writeFileSync(path.join(root, "public.txt"), "public")
    const server = await vite.createServer({
      root,
      logLevel: "silent",
      configFile: false,
      appType: "spa",
      server: { host: "127.0.0.1", port: 0, strictPort: false },
    })
    await server.listen()
    try {
      await run(server.resolvedUrls!.local[0])
    } finally {
      await server.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test("refuses a denied file read with a query", async () => {
  await withServer(async (url) => {
    const response = await fetch(url + ".env?raw")
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain("leak-me")
  })
})

test("serves an allowed file and refuses the plain denied path", async () => {
  await withServer(async (url) => {
    expect((await fetch(url + "public.txt")).status).toBe(200)
    expect(await (await fetch(url + "public.txt")).text()).toContain("public")
    expect((await fetch(url + ".env")).status).toBe(403)
  })
})
