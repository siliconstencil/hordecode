// Serve shutdown on SIGINT/SIGTERM, modeled on opencode 2.5.0
// packages/cli/src/shutdown-deadline.ts and the worker shutdown order in
// cli/tui/worker.ts.
import { hangupEnds } from "./hangup"
import { markShutdown } from "@/session/stop-reason"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Otlp } from "@opencode-ai/core/observability/otlp"
import { InstanceRuntime } from "@/project/instance-runtime"
import { AppRuntime } from "@/effect/app-runtime"
import { PeerIdentity } from "@/peer/identity"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { Effect } from "effect"
import { settleInterruptedRunState } from "./run-state-settle"

export const SERVE_SHUTDOWN_DEADLINE_MS = 10_000
export const SERVE_SIGNAL_CLEANUP_TIMEOUT_MS = 2_000
// Bound instance disposal inside
// the cleanup budget; the database retry path can take up to 120 s.
const SERVE_SIGNAL_DISPOSE_TIMEOUT_MS = 400
const SERVE_SHUTDOWN_LOG_FLUSH_MS = 1_500

export function installServeShutdown(server: { stop: (close?: boolean) => Promise<void> }) {
  let started = false
  let exited = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<string, number>()
  let supervisorInstanceID: string | undefined
  const supervisorLookup = AppRuntime.runPromise(
    SupervisorRegistryService.Service.use((registry) => Effect.succeed(registry.instanceID)),
  )
    .then((id) => {
      supervisorInstanceID = id
      return id
    })
    .catch(() => undefined)

  const report = (reason: string) => {
    const now = Date.now()
    const lines = [...pending.entries()].map(
      ([label, startedAt]) => `  ${((now - startedAt) / 1000).toFixed(1)}s  ${label}`,
    )
    return [`${reason}; exiting. Still pending:`, ...(lines.length > 0 ? lines : ["  nothing tracked"]), ""].join(
      "\n",
    )
  }

  const exit = (code: number) => {
    if (exited) return
    exited = true
    if (deadline) clearTimeout(deadline)
    process.exitCode = code
    void Otlp.flush().finally(() => process.exit(code))
  }

  const shutdown = async (signal: "SIGINT" | "SIGTERM") => {
    markShutdown() // Hordecode /recover: session/stop-reason.ts
    const cleanupDeadline = Date.now() + SERVE_SIGNAL_CLEANUP_TIMEOUT_MS
    const remaining = () => Math.max(0, cleanupDeadline - Date.now())
    const bound = <T>(work: Promise<T>, fallback: T, timeoutMs: number) =>
      Promise.race([
        work,
        new Promise<T>((resolve) => setTimeout(() => resolve(fallback), Math.min(timeoutMs, remaining()))),
      ])
    deadline = setTimeout(() => {
      if (exited) return
      process.stderr.write(report(`shutdown did not finish within ${SERVE_SHUTDOWN_DEADLINE_MS / 1000}s`))
      setTimeout(() => {
        exited = true
        process.exit(1)
      }, SERVE_SHUTDOWN_LOG_FLUSH_MS)
    }, SERVE_SHUTDOWN_DEADLINE_MS)

    pending.set("tool process groups", Date.now())
    const killed = CrossSpawnSpawner.killTrackedProcessGroups().catch(() => undefined)
    settleInterruptedRunState({ owner: PeerIdentity.id, supervisorInstanceID, busyTimeoutMs: 100 })

    pending.set("instance disposal", Date.now())
    await bound(InstanceRuntime.disposeAllInstances().catch(() => undefined), undefined, SERVE_SIGNAL_DISPOSE_TIMEOUT_MS)
    pending.delete("instance disposal")

    supervisorInstanceID = supervisorInstanceID ?? (await bound(supervisorLookup, undefined, remaining()))
    await bound(killed.then(() => undefined), undefined, remaining())
    pending.delete("tool process groups")

    pending.set("HTTP server", Date.now())
    await bound(server.stop(true).catch(() => undefined), undefined, remaining())
    pending.delete("HTTP server")

    pending.set("run state settle", Date.now())
    settleInterruptedRunState({
      owner: PeerIdentity.id,
      supervisorInstanceID,
      busyTimeoutMs: Math.min(1000, remaining()),
    })
    pending.delete("run state settle")

    exit(signal === "SIGTERM" ? 143 : 130)
  }

  const onSignal = (signal: "SIGINT" | "SIGTERM") => {
    if (started) {
      process.stderr.write(report(`received ${signal} again during shutdown`))
      if (deadline) clearTimeout(deadline)
      exited = true
      process.exit(1)
    }
    started = true
    void shutdown(signal)
  }
  const onSigint = () => onSignal("SIGINT")
  const onSigterm = () => onSignal("SIGTERM")
  // Opencode 2.5.0 packages/cli/src/shutdown-deadline.ts:42-45.
  // A terminal close sends SIGHUP; under nohup it stays ignored.
  const onHangup = () => process.kill(process.pid, "SIGTERM")
  const hangup = hangupEnds()
  process.on("SIGINT", onSigint)
  process.on("SIGTERM", onSigterm)
  if (hangup) process.on("SIGHUP", onHangup)

  return () => {
    if (started) return
    process.off("SIGINT", onSigint)
    process.off("SIGTERM", onSigterm)
    if (hangup) process.off("SIGHUP", onHangup)
  }
}
