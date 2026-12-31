import { Uncaught } from "../uncaught"
import { markShutdown } from "@/session/stop-reason"
import { Server } from "@/server/server"
import { InstanceRuntime } from "@/project/instance-runtime"
import { TrustGate } from "@/project/trust-gate"
import { Rpc } from "@/util/rpc"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { upgrade } from "@/cli/upgrade"
import { Config } from "@/config/config"
import { GlobalBus } from "@/bus/global"
import { ServerAuth } from "@/server/auth"
import { writeHeapSnapshot } from "node:v8"
import { Heap } from "@/cli/heap"
import { AppRuntime } from "@/effect/app-runtime"
import { Database } from "@opencode-ai/core/storage"
import { PeerInstance } from "@/peer/instance"
// Fork: exit drain of in-flight checkpoint writers from MiMo v0.1.11 packages/opencode/src/cli/cmd/tui/worker.ts:106.
import { drainCheckpointWriters, TUI_WORKER_DRAIN_TIMEOUT_MS } from "../checkpoint-drain"
import { Effect } from "effect"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { Log } from "@opencode-ai/core/util"
import { Installation } from "@/installation"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { IDLE_START_GRACE_MS, setIdleStartGraceMs } from "@opencode-ai/core/session/checkpoint"

// Fork (exitdrain): an idle in the interactive TUI is often the first step of
// an exit (Ctrl+C, Ctrl+C); the idle checkpoint writer waits out the exit window
// so that exit starts no writer it would abort (core/session/checkpoint.ts).
setIdleStartGraceMs(IDLE_START_GRACE_MS)

// Parent waits TUI_WORKER_SHUTDOWN_TIMEOUT_MS before worker.terminate; keep disposal below
// the remaining budget after the 1.5 s drain and 200 ms process-group kill (opencode 2.2.5 bounds
// shutdown with a deadline).
const TUI_WORKER_DISPOSE_TIMEOUT_MS = 2_500

Heap.start()

// Worker has its own isolated module registry — Log.init on the main thread
// has no effect here. Re-initialize so Log.create() loggers write to file
// instead of stderr when --print-logs is not set.
await Log.init({
  // HORDECODE_ first per docs/NETWORK.md:6
  print: (process.env.HORDECODE_PRINT_LOGS ?? process.env.OPENCODE_PRINT_LOGS) === "1",
  dev: Installation.isLocal(),
  level: ((process.env.HORDECODE_LOG_LEVEL ?? process.env.OPENCODE_LOG_LEVEL) as Log.Level) ?? (Installation.isLocal() ? "DEBUG" : "INFO"),
})

const workerLog = Log.create({ service: "tui-worker" })

const uninstallUncaught = Uncaught.install("tui-worker")

// Subscribe to global events and forward them via RPC
GlobalBus.on("event", (event) => {
  Rpc.emit("global.event", event)
})

let server: Awaited<ReturnType<typeof Server.listen>> | undefined

export const rpc = {
  trustWarnings() {
    return TrustGate._drainWarnings()
  },
  async fetch(input: { url: string; method: string; headers: Record<string, string>; body?: string }) {
    const headers = { ...input.headers }
    const auth = ServerAuth.header()
    if (auth && !headers["authorization"] && !headers["Authorization"]) {
      headers["Authorization"] = auth
    }
    const request = new Request(input.url, {
      method: input.method,
      headers,
      body: input.body,
    })
    const response = await Server.Default().app.fetch(request)
    const body = await response.text()
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
    }
  },
  snapshot() {
    // FORK_DELTA (SF-D2): write under the horde log dir, not the launch cwd.
    const stamp = new Date().toISOString().replace(/[:.]/g, "")
    return writeHeapSnapshot(path.join(Global.Path.log, `server-${stamp}.heapsnapshot`))
  },
  async server(input: { port: number; hostname: string; mdns?: boolean; cors?: string[]; hosts?: string[] }) {
    if (server) await server.stop(true)
    server = await Server.listen(input)
    // Fork delta: hand the listener credentials to the TUI main thread.
    return { url: server.url.toString(), auth: { username: server.auth.username, password: server.auth.password } }
  },
  async checkUpgrade(input: { directory: string }) {
    await InstanceRuntime.load({ directory: input.directory })
    await upgrade().catch(() => {})
  },
  async reload() {
    await AppRuntime.runPromise(
      Effect.gen(function* () {
        const cfg = yield* Config.Service
        yield* cfg.invalidate()
        yield* disposeAllInstancesAndEmitGlobalDisposed({ swallowErrors: true })
      }),
    )
  },
  async shutdown() {
    // Hordecode /recover (session/stop-reason.ts): turns stopped by this shutdown read "interrupted (Hordecode stopped)".
    markShutdown()
    // Fork: exit drain of in-flight checkpoint writers from MiMo v0.1.11 packages/opencode/src/cli/cmd/tui/worker.ts:106.
    // The drain bound is shared with the parent wait in checkpoint-drain.ts
    // (opencode 2.2.5 packages/cli/src/shutdown-deadline.ts bounds the whole shutdown).
    await AppRuntime.runPromise(
      drainCheckpointWriters({ timeoutMs: TUI_WORKER_DRAIN_TIMEOUT_MS }).pipe(Effect.catchCause(() => Effect.void)),
    )
    // Kill tracked detached shell process groups before disposal can outlast the
    // parent's 5 s shutdown wait (opencode/MiMo workers have no process-group cleanup).
    await CrossSpawnSpawner.killTrackedProcessGroups()
    // Bound instance disposal so the shutdown RPC returns before the parent terminates
    // the worker and orphans detached shell children.
    const dispose = InstanceRuntime.disposeAllInstances().catch((error) => {
      workerLog.error("instance disposal failed during shutdown", {
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      })
    })
    const disposed = await Promise.race([
      dispose.then(() => true),
      Bun.sleep(TUI_WORKER_DISPOSE_TIMEOUT_MS).then(() => false),
    ])
    if (!disposed) {
      workerLog.warn("instance disposal timed out during worker shutdown", {
        timeoutMs: TUI_WORKER_DISPOSE_TIMEOUT_MS,
      })
    }
    // Hordecode (opencode 1.19.6 cli/cmd/tui/worker.ts shutdown has no peer step): mark this instance peer row stopped on exit; the
    // PeerInstance layer finalizer was not reached here, so exited TUIs stayed listed live.
    try {
      Database.use((db) => PeerInstance.markStopped(db))
    } catch (error) {
      workerLog.warn("peer instance stop failed during shutdown", { error: String(error) })
    }
    if (server) await server.stop(true)
    uninstallUncaught()
  },
}

Rpc.listen(rpc)
// Tell the TUI thread the handler is installed; it holds its first call until then (cmd/tui.ts).
Rpc.emit("ready", true)
