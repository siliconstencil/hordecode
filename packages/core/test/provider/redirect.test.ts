import { afterAll, beforeEach, expect, test } from "bun:test"
import { CrossOriginRedirectError, guardRedirects } from "@opencode-ai/core/provider/redirect"

const seen: { url: string; headers: Record<string, string>; method: string; body: string }[] = []
const record = async (request: Request) =>
  seen.push({ url: request.url, headers: Object.fromEntries(request.headers), method: request.method, body: await request.text() })
const other = Bun.serve({
  port: 0,
  async fetch(request) {
    await record(request)
    return new Response("other")
  },
})
const origin = Bun.serve({
  port: 0,
  async fetch(request) {
    await record(request)
    const url = new URL(request.url)
    if (url.pathname === "/away") return Response.redirect(`http://127.0.0.1:${other.port}/landed`, 307)
    if (url.pathname === "/here") return Response.redirect(`${url.origin}/landed`, 307)
    if (url.pathname === "/see") return Response.redirect(`${url.origin}/landed`, 303)
    return new Response("same")
  },
})
beforeEach(() => void (seen.length = 0))
afterAll(() => {
  origin.stop(true)
  other.stop(true)
})

const KEYS = { authorization: "Bearer sk-sentinel", "x-api-key": "sk-sentinel", "api-key": "sk-sentinel", "x-goog-api-key": "sk-sentinel", cookie: "a=sk-sentinel", "x-custom": "sk-sentinel" }
const send = (path: string, fetchFn: typeof fetch = fetch) =>
  guardRedirects(fetchFn)(`http://127.0.0.1:${origin.port}${path}`, {
    method: "POST",
    headers: { ...KEYS, "content-type": "application/json" },
    body: '{"a":1}',
  })

test("a redirect to another origin is refused and the other origin receives nothing", async () => {
  const error = await send("/away").catch((e) => e)
  expect(error).toBeInstanceOf(CrossOriginRedirectError)
  expect(error.message).toContain(`http://127.0.0.1:${origin.port}`)
  expect(error.message).toContain(`http://127.0.0.1:${other.port}`)
  expect(seen).toHaveLength(1)
  expect(seen.some((entry) => entry.url.includes(`:${other.port}`))).toBe(false)
})

test("a same-origin 307 keeps method, body and headers", async () => {
  expect(await (await send("/here")).text()).toBe("same")
  expect(seen).toHaveLength(2)
  expect(seen[1]).toMatchObject({ method: "POST", body: '{"a":1}' })
  expect(seen[1].headers["x-api-key"]).toBe("sk-sentinel")
})

test("a same-origin 303 becomes GET without a body", async () => {
  await send("/see")
  expect(seen[1]).toMatchObject({ method: "GET", body: "" })
})

test("a caller's own fetch is never used to reach another origin", async () => {
  let calls = 0
  const login = ((input: string, init?: RequestInit) => {
    calls++
    return fetch(input, init)
  }) as typeof fetch
  await send("/away", login).catch(() => undefined)
  expect(calls).toBe(1)
  expect(seen).toHaveLength(1)
})
