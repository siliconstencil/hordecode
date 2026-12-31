import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import {
  MEMORY_LOCK_TIMEOUT_MS,
  isMemoryPath,
  memoryLockKey,
  memoryLockMessage,
  memoryRootLockKey,
} from "@opencode-ai/core/tool/memory-path-guard"
import { Effect } from "effect"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"

const locks = KeyedMutex.makeUnsafe<string>()

/**
 * Runs `effect` as the only file tool working on `files` in this process, from the read to the write.
 *
 * Every tool that reads a file and writes it back takes this lock, so agents working in parallel cannot undo each
 * other's change. Keys are taken in sorted order, so two calls over the same files cannot block each other. The lock
 * is not reentrant: never call one locked tool from inside another.
 *
 * Provenance: opencode 2.5.0 packages/core/src/file-mutation.ts:111 shares one lock between edit and patch. opencode
 * 1.19.6 and MiMo 0.1.11 tool/edit.ts lock edit only.
 */
export function withFileLock(files: ReadonlyArray<string>) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() =>
      Array.from(new Set(files.map((file) => FSUtil.resolve(file))))
        .sort()
        .reduceRight((result, key) => locks.withLock(key)(result), effect),
    )
}

/**
 * Runs `effect` under the cross-process lock of the memory folder when `file` is a memory file, else as it is: shared
 * root lock, then the file key, the order edit.ts and write.ts use. Memory files are written by every horde of the
 * machine, so the lock of this process is not enough for them. Take it outside `withFileLock`.
 */
export function withMemoryLock(flock: EffectFlock.Interface, tool: string, file: string) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    if (!isMemoryPath(file)) return effect
    return flock
      .withSharedLock(
        flock.withLock(effect, memoryLockKey(file), undefined, MEMORY_LOCK_TIMEOUT_MS),
        memoryRootLockKey(),
        undefined,
        MEMORY_LOCK_TIMEOUT_MS,
      )
      .pipe(
        Effect.catchIf(
          (error): error is EffectFlock.LockError => error instanceof EffectFlock.LockTimeoutError || error instanceof EffectFlock.LockCompromisedError,
          (error) => Effect.die(new RecoverableError(memoryLockMessage(tool, file, error))),
        ),
      ) as Effect.Effect<A, E, R>
  }
}

/**
 * Remembers the bytes of `file` and returns the check to run right before writing: it refuses when they changed.
 *
 * The lock above ends at this process, and a permission question can stay open for minutes. Without the check the write
 * replaced what the user saved in an editor, or what another horde wrote, in the meantime. Take it before the read the
 * change is based on. A cross-process lock is not used: an editor would not honour it.
 *
 * Own rule: opencode 1.19.6, 2.5.0 and MiMo 0.1.12 write without looking again.
 */
export const watchFile = Effect.fnUntraced(function* (fs: FSUtil.Interface, file: string) {
  const bytes = fs.readFile(file).pipe(Effect.catch(() => Effect.succeed(undefined)))
  const before = yield* bytes
  return Effect.gen(function* () {
    const now = yield* bytes
    if (before === undefined ? now === undefined : now !== undefined && Buffer.compare(before, now) === 0) return
    throw new RecoverableError(
      now === undefined
        ? `${file} was deleted or moved by someone else while this change was waiting. Nothing was written. Check what happened before you create it again.`
        : `${file} was changed by someone else while this change was waiting. Nothing was written, their version is on disk. Read the file again, then make the change on the current text.`,
    )
  })
})
