import path from "path"
import { Effect } from "effect"
import { Flock } from "@opencode-ai/core/util"

/**
 * One reader-writer of a job file at a time, also between two hordes open in one folder.
 *
 * Hordecode-own: the locks in shared-map.ts and cron-task.ts hold inside one process only, so two processes
 * that saved in the same moment both read the old file and the later write dropped the other's job. MiMo 0.1.11 has one
 * scheduler per folder in memory and no such file. A lock that cannot be had in 5 s is not waited for: a save without it
 * may lose a job, no save at all loses it surely.
 */
export const withFileMutex = <A, E, R>(file: string, body: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() =>
      Flock.acquire(`cron-file:${path.resolve(file)}`, {
        ownerLiveness: true,
        timeoutMs: 5_000,
        baseDelayMs: 5,
        maxDelayMs: 50,
      }),
    ).pipe(Effect.orElseSucceed(() => undefined)),
    () => body,
    (lease) => (lease ? Effect.tryPromise(() => lease.release()).pipe(Effect.ignore) : Effect.void),
  )
