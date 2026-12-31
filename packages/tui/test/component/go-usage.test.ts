import { beforeEach, describe, expect, test } from "bun:test"
import { goUsage, loadGoUsage, resetGoUsage } from "../../src/component/go-usage"

const meters = {
  rolling: { percent: 12, limited: false, resetsAt: 1 },
  weekly: { percent: 45, limited: false, resetsAt: 2 },
  monthly: { percent: 80, limited: false, resetsAt: 3 },
}

const client = (answer: () => Promise<{ data?: unknown; error?: unknown }>) => {
  const calls = { n: 0 }
  return {
    calls,
    client: {
      usage: {
        go: () => {
          calls.n++
          return answer()
        },
      },
    },
  }
}

beforeEach(() => resetGoUsage())

describe("go usage store", () => {
  test("starts loading, then ready with the meters", async () => {
    expect(goUsage().status).toBe("loading")
    const c = client(async () => ({ data: meters }))
    await loadGoUsage(c.client)
    expect(goUsage()).toEqual({ status: "ready", data: meters })
  })

  test("null means no Go key: nothing to show", async () => {
    await loadGoUsage(client(async () => ({ data: null })).client)
    expect(goUsage()).toEqual({ status: "none", data: undefined })
  })

  test("an error body or a thrown request is unavailable and never throws", async () => {
    await loadGoUsage(client(async () => ({ error: { _tag: "UpstreamError" } })).client)
    expect(goUsage().status).toBe("unavailable")
    resetGoUsage()
    await loadGoUsage(
      client(async () => {
        throw new Error("network down")
      }).client,
    )
    expect(goUsage().status).toBe("unavailable")
  })

  test("keeps the last meters when a later refresh fails", async () => {
    await loadGoUsage(client(async () => ({ data: meters })).client)
    await loadGoUsage(client(async () => ({ error: {} })).client, { force: true })
    expect(goUsage()).toMatchObject({ status: "unavailable", data: meters, reason: "request failed" })
    expect(typeof goUsage().at).toBe("number")
  })

  test("carries the failure reason and the age of the kept meters", async () => {
    await loadGoUsage(client(async () => ({ data: meters })).client)
    await loadGoUsage(
      client(async () => ({ error: { data: { message: "This key is not a Go subscription key" } } })).client,
      { force: true },
    )
    const at = goUsage().at
    expect(goUsage().status).toBe("unavailable")
    expect(goUsage().reason).toBe("This key is not a Go subscription key")
    expect(typeof at).toBe("number")
    await loadGoUsage(client(async () => ({ error: { message: "OpenCode Go usage is unavailable" } })).client, {
      force: true,
    })
    expect(goUsage().reason).toBe("OpenCode Go usage is unavailable")
    expect(goUsage().at).toBe(at)
  })

  test("surfaces share one request: a fresh load inside the window is skipped unless forced", async () => {
    const c = client(async () => ({ data: meters }))
    await Promise.all([loadGoUsage(c.client), loadGoUsage(c.client)])
    await loadGoUsage(c.client)
    expect(c.calls.n).toBe(1)
    await loadGoUsage(c.client, { force: true })
    expect(c.calls.n).toBe(2)
  })

  test("a hanging request times out and reports unavailable", async () => {
    const c = client(() => new Promise(() => {}))
    await loadGoUsage(c.client, { force: true, timeoutMs: 5 })
    expect(goUsage().status).toBe("unavailable")
    expect(goUsage().reason).toContain("timed out")
    expect(c.calls.n).toBe(1)
  })
})
