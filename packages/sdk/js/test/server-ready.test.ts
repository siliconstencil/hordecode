import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createOpencodeServer } from "../src/server"
import { createOpencodeServer as createOpencodeServerV2 } from "../src/v2/server"

// A stand-in for the launched command `horde`: prints FAKE_READY_LINE and stays up. PATH holds only this
// directory, so a launch of `opencode` (the upstream name) cannot succeed.
let dir: string
const previous = process.env.PATH

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "sdk-ready-"))
  const bin = path.join(dir, "horde")
  await Bun.write(bin, '#!/bin/sh\necho "$FAKE_READY_LINE"\nexec /bin/sleep 30\n')
  await chmod(bin, 0o755)
  process.env.PATH = dir
})

afterAll(async () => {
  process.env.PATH = previous
  delete process.env.FAKE_READY_LINE
  await rm(dir, { recursive: true, force: true })
})

for (const [name, start] of [
  ["v1", createOpencodeServer],
  ["v2", createOpencodeServerV2],
] as const) {
  describe.skipIf(process.platform === "win32")(`${name} server start`, () => {
    for (const product of ["hordecode", "opencode"]) {
      test(`resolves on the "${product} server listening" line`, async () => {
        process.env.FAKE_READY_LINE = `${product} server listening on http://127.0.0.1:4555`
        const server = await start({ timeout: 2000 })
        server.close()
        expect(server.url).toBe("http://127.0.0.1:4555")
      })
    }
  })
}
