import type { TuiPluginHost } from "./plugin/runtime"

// Total time the TUI waits for plugin teardown before leaving the finalizer.
// The opencode plugin host bounds itself a little earlier (2500 ms) so it can
// log the plugin that stalled before this guard fires.
export const PLUGIN_DISPOSE_TIMEOUT_MS = 3000

export async function disposePluginHost(host: TuiPluginHost, timeoutMs = PLUGIN_DISPOSE_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs)
  })
  const dispose = host
    .dispose()
    .then(() => "done" as const)
    .catch((error) => {
      console.error("Failed to dispose TUI plugins", error)
      return "done" as const
    })
  const result = await Promise.race([dispose, timeout])
  if (timer) clearTimeout(timer)
  if (result === "timeout") console.error(`TUI plugin shutdown exceeded ${timeoutMs} ms; continuing exit.`)
}
