export * as ArchiveHost from "./archive-host"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive worker.
// One short-lived worker per job (jobs are rare: a backup at most weekly, a seal
// per closed month). If no worker can start, the job runs in process, as the
// model host does (packages/memory/src/embedding/model-host.ts).

declare const HORDECODE_ARCHIVE_WORKER_PATH: string | undefined

export async function run<T>(op: string, args: Record<string, unknown>): Promise<T> {
  const url =
    typeof HORDECODE_ARCHIVE_WORKER_PATH !== "undefined"
      ? HORDECODE_ARCHIVE_WORKER_PATH
      : new URL("./archive-worker.ts", import.meta.url).href
  let worker: Worker | undefined
  try {
    if (typeof Worker !== "undefined" && process.env.HORDECODE_ARCHIVE_INLINE !== "1") worker = new Worker(url)
  } catch {
    worker = undefined
  }
  if (!worker) {
    const { run: inline } = await import("./archive-worker")
    return (await inline(op, args)) as T
  }
  const active = worker
  return await new Promise<T>((resolve, reject) => {
    active.onmessage = (event: MessageEvent<{ ok: boolean; value?: T; error?: string }>) => {
      active.terminate()
      if (event.data.ok) resolve(event.data.value as T)
      else reject(new Error(event.data.error ?? "archive worker failed"))
    }
    active.onerror = (event) => {
      active.terminate()
      reject(new Error(`archive worker error: ${(event as ErrorEvent).message ?? String(event)}`))
    }
    active.postMessage({ op, args })
  })
}
