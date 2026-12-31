/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { SDKProvider, useSDK, type EventSource, type SDKTimeouts } from "../../src/context/sdk"

async function wait(fn: () => boolean, timeout = 500) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(5)
  }
}

async function sleep(ms: number) {
  await Bun.sleep(ms)
}

function mountSDK(props: { fetch: typeof fetch; events?: EventSource; timeouts?: SDKTimeouts }) {
  let sdk!: ReturnType<typeof useSDK>
  const states: Array<string | undefined> = []
  let dispose!: () => void

  createRoot((nextDispose) => {
    dispose = nextDispose
    const Consumer = () => {
      sdk = useSDK()
      createEffect(() => {
        states.push(sdk.connection)
      })
      return null
    }
    return (
      <SDKProvider url="http://test" directory="/tmp/opencode/packages/tui" fetch={props.fetch} events={props.events} timeouts={props.timeouts}>
        <Consumer />
      </SDKProvider>
    )
  })

  return { sdk, states, dispose }
}

function hangingFetch(onCall: () => void): typeof fetch {
  return ((input: RequestInfo | URL) => {
    onCall()
    const signal = input instanceof Request ? input.signal : undefined
    return new Promise<Response>((_, reject) => {
      const abort = () => reject(new DOMException("Aborted", "AbortError"))
      if (signal?.aborted) return abort()
      signal?.addEventListener("abort", abort, { once: true })
    })
  }) as typeof fetch
}

function sseResponse(event: Record<string, unknown>) {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
}

test("SSE connect timeout aborts the hanging request and reconnects", async () => {
  let calls = 0
  const mounted = mountSDK({
    fetch: hangingFetch(() => {
      calls += 1
    }),
    timeouts: { sseConnectMs: 30, sseIdleMs: 200, sseRetryMs: 5, sseMaxRetryMs: 10 },
  })
  try {
    await wait(() => calls >= 2)
    expect(mounted.states).toContain("reconnecting")
    mounted.dispose()
    const afterDispose = calls
    await sleep(50)
    expect(calls).toBe(afterDispose)
  } finally {
    mounted.dispose()
  }
})

test("SSE idle watchdog aborts a silent stream and reconnects", async () => {
  let calls = 0
  const mounted = mountSDK({
    fetch: ((input: RequestInfo | URL) => {
      calls += 1
      if (calls === 1) {
        return Promise.resolve(
          sseResponse({
            directory: "/tmp/opencode/packages/tui",
            payload: { id: "evt_connected", type: "server.connected", properties: {} },
          }),
        )
      }
      const signal = input instanceof Request ? input.signal : undefined
      return new Promise<Response>((_, reject) => {
        const abort = () => reject(new DOMException("Aborted", "AbortError"))
        if (signal?.aborted) return abort()
        signal?.addEventListener("abort", abort, { once: true })
      })
    }) as typeof fetch,
    timeouts: { sseConnectMs: 100, sseIdleMs: 30, sseRetryMs: 5, sseMaxRetryMs: 10 },
  })
  try {
    await wait(() => calls >= 2)
    expect(mounted.states).toContain("connected")
    expect(mounted.states).toContain("reconnecting")
  } finally {
    mounted.dispose()
  }
})

test("event subscription that hangs times out, falls back to SSE, and late unsub is called on dispose", async () => {
  let resolveSubscribe!: (unsub: () => void) => void
  let unsubCalls = 0
  const events: EventSource = {
    subscribe: () =>
      new Promise<() => void>((resolve) => {
        resolveSubscribe = resolve
      }),
  }
  let calls = 0
  const mounted = mountSDK({
    events,
    fetch: hangingFetch(() => {
      calls += 1
    }),
    timeouts: { subscribeMs: 30, sseConnectMs: 40, sseIdleMs: 200, sseRetryMs: 5, sseMaxRetryMs: 10 },
  })
  try {
    await wait(() => calls >= 1)
    mounted.dispose()
    resolveSubscribe(() => {
      unsubCalls += 1
    })
    await sleep(10)
    expect(unsubCalls).toBe(1)
  } finally {
    mounted.dispose()
  }
})

test("dispose before events.subscribe resolves still calls the late unsub", async () => {
  let resolveSubscribe!: (unsub: () => void) => void
  let unsubCalls = 0
  const events: EventSource = {
    subscribe: () =>
      new Promise<() => void>((resolve) => {
        resolveSubscribe = resolve
      }),
  }
  const mounted = mountSDK({
    events,
    fetch: hangingFetch(() => {}),
    timeouts: { subscribeMs: 5_000 },
  })
  mounted.dispose()
  resolveSubscribe(() => {
    unsubCalls += 1
  })
  await sleep(10)
  expect(unsubCalls).toBe(1)
})

test("SSE reconnect gives up and reports disconnected after maxRetries", async () => {
  let calls = 0
  const mounted = mountSDK({
    fetch: hangingFetch(() => {
      calls += 1
    }),
    timeouts: { sseConnectMs: 5, sseIdleMs: 200, sseRetryMs: 2, sseMaxRetryMs: 4, maxRetries: 2 },
  })
  try {
    await wait(() => calls >= 3)
    await wait(() => mounted.states.includes("disconnected"))
    const afterGiveUp = calls
    await sleep(40)
    expect(calls).toBe(afterGiveUp)
    expect(mounted.states.at(-1)).toBe("disconnected")
  } finally {
    mounted.dispose()
  }
})
