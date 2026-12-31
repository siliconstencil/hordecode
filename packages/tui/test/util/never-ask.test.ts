import { expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { readNeverAsk, saveNeverAsk } from "../../src/util/never-ask"

const client = (status: number, body: unknown) =>
  createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (async () => Response.json(body, { status })) as unknown as typeof fetch,
  })

test("the saved state is read back in both directions", async () => {
  expect(await readNeverAsk(client(200, true), { directory: "/p" })).toBe(true)
  expect(await readNeverAsk(client(200, false), { directory: "/p" })).toBe(false)
})

test("a failed read leaves the screen state alone", async () => {
  expect(await readNeverAsk(client(500, { message: "no" }), {})).toBeUndefined()
})

test("a refused save is reported to the caller", async () => {
  await saveNeverAsk(client(200, true), { enabled: true })
  expect(saveNeverAsk(client(400, { message: "no" }), { enabled: true })).rejects.toBeDefined()
})
