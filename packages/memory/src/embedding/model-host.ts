// Hordecode-own: owns the one worker the local models run in.
import { Log } from "@opencode-ai/core/util"
import { createModelRuntime, type ModelArgs } from "./model-runtime"

const log = Log.create({ service: "memory.model" })

declare const HORDECODE_MODEL_WORKER_PATH: string | undefined

export type ModelKind = "embed" | "rerank"
// A crash loop would reload hundreds of megabytes on every search.
const MAX_CRASHES = 2
// Bun's Worker has ref/unref; the DOM type does not declare them.
type Handle = Worker & { ref(): void; unref(): void }

type Pending = { op: string; args: ModelArgs; resolve: (value: any) => void; reject: (error: Error) => void }

export function createModelHost(
  options: { url?: string; inline?: (op: string, args: ModelArgs) => Promise<unknown> } = {},
) {
  let worker: Handle | undefined
  let ready = false
  let inline = options.inline
  let crashes = 0
  let next = 0
  let unstartable = false
  const pending = new Map<number, Pending>()
  const users = new Set<ModelKind>()

  const local = () => (inline ??= createModelRuntime())
  // A compiled binary names its embedded worker through the define (script/build.ts).
  const url = () =>
    options.url ??
    (typeof HORDECODE_MODEL_WORKER_PATH !== "undefined"
      ? HORDECODE_MODEL_WORKER_PATH
      : new URL("./model-worker.ts", import.meta.url).href)

  // Loading must not keep a finished process alive; an inference someone awaits must.
  const hold = () => {
    if ([...pending.values()].some((p) => p.op === "embed" || p.op === "rerank.score")) worker?.ref()
    else worker?.unref()
  }

  const stop = () => {
    const old = worker
    worker = undefined
    ready = false
    old?.terminate()
  }

  const failed = (source: Handle, message: string) => {
    if (worker !== source) return
    const started = ready
    stop()
    const waiting = [...pending.values()]
    pending.clear()
    if (!started) {
      // No worker file or no worker support: the models run here, as they did before the worker.
      unstartable = true
      log.warn("model worker cannot start, models run in process", { error: message })
      for (const p of waiting) local()(p.op, p.args).then(p.resolve, p.reject)
      return
    }
    crashes++
    log.warn("model worker failed", { error: message, crashes })
    for (const p of waiting) p.reject(new Error(`model worker failed: ${message}`))
  }

  const start = () => {
    if (worker) return worker
    if (typeof Worker === "undefined") {
      unstartable = true
      return undefined
    }
    let source: Handle
    try {
      source = new Worker(url()) as Handle
    } catch (error) {
      unstartable = true
      log.warn("model worker cannot start, models run in process", { error: String(error) })
      return undefined
    }
    source.onmessage = (event: MessageEvent) => {
      if (worker !== source) return
      const data = event.data as { ready?: true; id: number; value?: unknown; error?: string }
      if (data.ready) {
        ready = true
        return
      }
      const waiting = pending.get(data.id)
      if (!waiting) return
      pending.delete(data.id)
      hold()
      if (data.error !== undefined) waiting.reject(new Error(data.error))
      else waiting.resolve(data.value)
    }
    source.onerror = (event: ErrorEvent) => {
      event.preventDefault?.()
      failed(source, event.message)
    }
    worker = source
    source.unref()
    return source
  }

  const send = <T>(op: string, args: ModelArgs): Promise<T> => {
    if (crashes >= MAX_CRASHES) return Promise.reject(new Error("model worker gave up after repeated crashes"))
    const target = unstartable ? undefined : start()
    if (!target) return local()(op, args) as Promise<T>
    return new Promise<T>((resolve, reject) => {
      const id = ++next
      pending.set(id, { op, args, resolve, reject })
      hold()
      target.postMessage({ id, op, args })
    })
  }

  return {
    request: <T = unknown>(op: string, args: ModelArgs & Record<string, unknown>, kind?: ModelKind) => {
      if (kind) users.add(kind)
      return send<T>(op, args)
    },
    // The last model gone means the whole worker goes, which returns the runtime's memory too.
    release: async (kind: ModelKind) => {
      users.delete(kind)
      if (kind === "rerank" && (worker || unstartable)) await send("rerank.release", {})
      if (users.size === 0 && pending.size === 0) stop()
    },
    running: () => worker !== undefined,
    close: stop,
  }
}

export type ModelHost = ReturnType<typeof createModelHost>

export const modelHost = createModelHost()
