import { type ChildProcess } from "node:child_process"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"

export const STDERR_TAIL_LIMIT = 4096

export interface StdioExitSnapshot {
  pid: number | null
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  hostShutdown: boolean
}

export class ObservingStdioTransport implements Transport {
  private readonly inner: StdioClientTransport
  private stderrTail = Buffer.alloc(0)
  private lastExit?: StdioExitSnapshot
  private hostShutdown = false

  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: Transport["onmessage"]

  constructor(params: ConstructorParameters<typeof StdioClientTransport>[0]) {
    this.inner = new StdioClientTransport(params)
    this.inner.onclose = () => this.onclose?.()
    this.inner.onerror = (error) => this.onerror?.(error)
    this.inner.onmessage = (message) => this.onmessage?.(message)
    // With stderr "pipe" the SDK exposes its PassThrough before start(), so
    // output is captured from the first byte instead of after connect().
    this.inner.stderr?.on("data", (chunk: Buffer | string) => {
      const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      this.stderrTail = Buffer.concat([this.stderrTail, next]).subarray(-STDERR_TAIL_LIMIT)
    })
  }

  get pid(): number | null {
    return this.inner.pid
  }

  async start(): Promise<void> {
    const started = this.inner.start()
    // The SDK clears its private child handle on close and never reports the
    // exit code, so capture the handle synchronously before a fast exit lands.
    const child = (this.inner as unknown as { _process?: ChildProcess })._process
    if (child) {
      this.lastExit = { pid: child.pid ?? null, exitCode: null, signalCode: null, hostShutdown: false }
      child.once("exit", (exitCode, signalCode) => {
        this.lastExit = { pid: child.pid ?? null, exitCode, signalCode, hostShutdown: this.hostShutdown }
      })
    }
    await started
  }

  send(message: JSONRPCMessage): Promise<void> {
    return this.inner.send(message)
  }

  close(): Promise<void> {
    this.hostShutdown = true
    if (this.lastExit && this.lastExit.exitCode == null && this.lastExit.signalCode == null) {
      this.lastExit = { ...this.lastExit, hostShutdown: true }
    }
    return this.inner.close()
  }

  exitSnapshot(): StdioExitSnapshot | undefined {
    return this.lastExit
  }

  stderrSnapshot(): string {
    return this.stderrTail.toString()
  }

  failureDetail(): string | undefined {
    const exit = this.lastExit
    const outcome =
      exit?.exitCode != null
        ? `exit code ${exit.exitCode}`
        : exit?.signalCode && !exit.hostShutdown
          ? `signal ${exit.signalCode}`
          : undefined
    if (!outcome) return undefined
    const tail = this.stderrTail.toString().trim()
    return tail ? `${outcome}; stderr tail: ${tail}` : outcome
  }
}
