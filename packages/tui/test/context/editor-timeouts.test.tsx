/** @jsxImportSource @opentui/solid */
import { afterEach, expect, jest, test } from "bun:test"
import { createRoot } from "solid-js"
import { EditorContextProvider, useEditorContext, type EditorIntegration } from "../../src/context/editor"
import { TestTuiContexts } from "../fixture/tui-environment"

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  readyState = FakeWebSocket.CONNECTING
  closed = false
  sent: string[] = []
  listeners = new Map<string, Set<(event: { data?: unknown }) => void>>()

  constructor(
    readonly url: string,
    readonly options?: { headers?: Record<string, string> },
  ) {}

  addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
    const current = this.listeners.get(type) ?? new Set<(event: { data?: unknown }) => void>()
    current.add(listener)
    this.listeners.set(type, current)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.closed = true
    this.readyState = FakeWebSocket.CLOSED
    this.emit("close", {})
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    this.emit("open", {})
  }

  message(data: unknown) {
    this.emit("message", { data })
  }

  emit(type: string, event: { data?: unknown }) {
    this.listeners.get(type)?.forEach((listener) => listener(event))
  }
}

const integration: EditorIntegration = {
  connection: () => ({ url: "ws://127.0.0.1:4001", source: "test" }),
}

function recordingWebSocket() {
  const sockets: FakeWebSocket[] = []
  const Impl = class extends FakeWebSocket {
    constructor(url: string, options?: { headers?: Record<string, string> }) {
      super(url, options)
      sockets.push(this)
    }
  } as unknown as typeof WebSocket
  return { sockets, Impl }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function mountEditor(timing: Parameters<typeof EditorContextProvider>[0]["timing"], Impl: typeof WebSocket) {
  let editor!: ReturnType<typeof useEditorContext>
  let dispose!: () => void

  createRoot((nextDispose) => {
    dispose = nextDispose
    const Consumer = () => {
      editor = useEditorContext()
      return null
    }
    return (
      <TestTuiContexts cwd="/tmp/test" paths={{ home: "/tmp/test/home" }}>
        <EditorContextProvider integration={integration} WebSocketImpl={Impl} timing={timing}>
          <Consumer />
        </EditorContextProvider>
      </TestTuiContexts>
    )
  })

  return { editor, dispose }
}

afterEach(() => {
  jest.useRealTimers()
})

test("unanswered initialize request times out, drops the socket and reconnects", async () => {
  jest.useFakeTimers()
  const ws = recordingWebSocket()
  const mounted = mountEditor({ requestTimeoutMs: 40, reconnectDelayMs: 5, handshakeTimeoutMs: 5_000 }, ws.Impl)
  await flush()
  expect(ws.sockets).toHaveLength(1)
  const first = ws.sockets[0]!
  first.open()
  expect(first.sent.some((line) => line.includes('"initialize"'))).toBeTrue()

  jest.advanceTimersByTime(39)
  await flush()
  expect(first.closed).toBeFalse()
  expect(mounted.editor.connected()).toBeTrue()

  jest.advanceTimersByTime(1)
  await flush()
  expect(first.closed).toBeTrue()
  expect(mounted.editor.connected()).toBeFalse()

  jest.advanceTimersByTime(5)
  await flush()
  expect(ws.sockets).toHaveLength(2)
  expect(ws.sockets[1]!.closed).toBeFalse()

  mounted.dispose()
})

test("initialize response clears the request timeout", async () => {
  jest.useFakeTimers()
  const ws = recordingWebSocket()
  const mounted = mountEditor({ requestTimeoutMs: 40, reconnectDelayMs: 5, handshakeTimeoutMs: 5_000 }, ws.Impl)
  await flush()
  const first = ws.sockets[0]!
  first.open()
  first.message(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: "2025-11-25", serverInfo: { name: "test", version: "0.0.0" } },
    }),
  )
  await flush()

  jest.advanceTimersByTime(200)
  await flush()
  expect(ws.sockets).toHaveLength(1)
  expect(first.closed).toBeFalse()
  expect(mounted.editor.connected()).toBeTrue()
  expect(mounted.editor.server()?.serverInfo?.name).toBe("test")

  mounted.dispose()
})

test("handshake timeout bounds sockets that never open and slows reconnect after fast attempts", async () => {
  jest.useFakeTimers()
  const ws = recordingWebSocket()
  const mounted = mountEditor(
    {
      handshakeTimeoutMs: 25,
      reconnectDelayMs: 5,
      reconnectMaxDelayMs: 15,
      slowReconnectAfterAttempts: 2,
      slowReconnectDelayMs: 40,
    },
    ws.Impl,
  )
  await flush()
  expect(ws.sockets).toHaveLength(1)

  // First attempt never opens: handshake timeout closes it, then reconnect after 5ms.
  jest.advanceTimersByTime(25)
  await flush()
  expect(ws.sockets[0]!.closed).toBeTrue()
  jest.advanceTimersByTime(4)
  await flush()
  expect(ws.sockets).toHaveLength(1)
  jest.advanceTimersByTime(1)
  await flush()
  expect(ws.sockets).toHaveLength(2)

  // Second attempt: delay is 10ms.
  jest.advanceTimersByTime(25)
  await flush()
  expect(ws.sockets[1]!.closed).toBeTrue()
  jest.advanceTimersByTime(9)
  await flush()
  expect(ws.sockets).toHaveLength(2)
  jest.advanceTimersByTime(1)
  await flush()
  expect(ws.sockets).toHaveLength(3)

  // Third attempt is past the fast window: delay is the slow interval (40ms).
  jest.advanceTimersByTime(25)
  await flush()
  expect(ws.sockets[2]!.closed).toBeTrue()
  jest.advanceTimersByTime(39)
  await flush()
  expect(ws.sockets).toHaveLength(3)
  jest.advanceTimersByTime(1)
  await flush()
  expect(ws.sockets).toHaveLength(4)

  mounted.dispose()
  jest.advanceTimersByTime(1_000)
  await flush()
  expect(ws.sockets).toHaveLength(4)
})

test("reconnect attempts are bounded and stop after the configured limit", async () => {
  jest.useFakeTimers()
  const ws = recordingWebSocket()
  const mounted = mountEditor(
    {
      handshakeTimeoutMs: 25,
      reconnectDelayMs: 5,
      maxReconnectAttempts: 2,
    },
    ws.Impl,
  )
  await flush()
  expect(ws.sockets).toHaveLength(1)

  for (let i = 0; i < 3; i++) {
    jest.advanceTimersByTime(25)
    await flush()
    expect(ws.sockets[i]!.closed).toBeTrue()
    jest.advanceTimersByTime(i === 1 ? 10 : 5)
    await flush()
  }
  expect(ws.sockets).toHaveLength(3)
  expect(mounted.editor.connected()).toBeFalse()

  jest.advanceTimersByTime(10_000)
  await flush()
  expect(ws.sockets).toHaveLength(3)

  mounted.dispose()
})

test("Zed selection polling backs off and stops after the configured limit", async () => {
  jest.useFakeTimers()
  const previous = process.env.ZED_TERM
  process.env.ZED_TERM = "true"
  let calls = 0
  const zedIntegration: EditorIntegration = {
    connection: () => undefined,
    selection: async () => {
      calls += 1
      return { type: "unavailable" }
    },
  }
  let dispose!: () => void
  let editor!: ReturnType<typeof useEditorContext>
  createRoot((nextDispose) => {
    dispose = nextDispose
    const Consumer = () => {
      editor = useEditorContext()
      return null
    }
    return (
      <TestTuiContexts cwd="/tmp/test" paths={{ home: "/tmp/test/home" }}>
        <EditorContextProvider integration={zedIntegration} timing={{ maxReconnectAttempts: 2 }}>
          <Consumer />
        </EditorContextProvider>
      </TestTuiContexts>
    )
  })
  try {
    await flush()
    expect(calls).toBe(1)
    jest.advanceTimersByTime(1_000)
    await flush()
    expect(calls).toBe(2)
    jest.advanceTimersByTime(2_000)
    await flush()
    expect(calls).toBe(3)
    jest.advanceTimersByTime(30_000)
    await flush()
    expect(calls).toBe(3)
    expect(editor.connected()).toBeFalse()
  } finally {
    dispose()
    if (previous === undefined) delete process.env.ZED_TERM
    else process.env.ZED_TERM = previous
  }
})
