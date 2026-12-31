import { Effect } from "effect"
import { SessionCheckpoint, CHECKPOINT_WRITER_TIMEOUT_MS } from "@opencode-ai/core/session/checkpoint"

// A checkpoint writer is a forked LLM round-trip billed to the session's child
// session. When the process exits, the instance scope closes and the writer is
// interrupted mid-call: the cost is paid, the checkpoint file is not written,
// and the watermark does not advance, so the next writer covers the same delta
// again.
//
// The bound is the writer's own timeout: an in-flight writer is awaited until
// it settles, because a shorter bound throws away a paid writer that was
// about to finish. Measured: 10/10 discarded paid writer runs
// dying exactly at the drain's old 60 s bound, with 0.0725 of the 0.0811 USD
// discarded cost billed inside the drain window; the longest measured writer
// run was 55.2 s over 36 runs. The wait is still bounded -- by the writer's own
// timeout -- and it is interruptible: the exit path installs a signal handler
// while the drain runs, so a second interrupt exits at once.
export const CHECKPOINT_DRAIN_TIMEOUT_MS = CHECKPOINT_WRITER_TIMEOUT_MS

// The TUI worker shutdown is bounded as a whole: the parent waits
// TUI_WORKER_SHUTDOWN_TIMEOUT_MS for the shutdown RPC, and the worker gives the
// checkpoint drain TUI_WORKER_DRAIN_TIMEOUT_MS so instance disposal and the
// server stop keep part of that budget (opencode 2.2.5
// packages/cli/src/shutdown-deadline.ts bounds the shutdown as a whole).
// 1 s keeps the whole TUI exit under the documented 2 s: on a resumed session a
// writer is in flight at almost every exit and the 2 s drain made exit 2.2-2.5 s
// (writers run 10-55 s, so the shorter bound discards no more of them;
// 1.5 s measured 1.94-1.95 s exits, too close to the bound).
export const TUI_WORKER_DRAIN_TIMEOUT_MS = 1_000
export const TUI_WORKER_SHUTDOWN_TIMEOUT_MS = 5_000

export const drainCheckpointWriters = Effect.fn("Cli.drainCheckpointWriters")(function* (input?: {
  timeoutMs?: number
}) {
  const checkpoint = yield* SessionCheckpoint.Service
  return yield* checkpoint.drainWriters({ timeoutMs: input?.timeoutMs ?? CHECKPOINT_DRAIN_TIMEOUT_MS })
})
