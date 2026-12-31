import { Effect, Semaphore } from "effect"
import { withFileMutex } from "./file-mutex"

/**
 * An in-memory map that mirrors one JSON file shared by every horde in a folder.
 *
 * Hordecode-own: MiMo 0.1.11 keeps these jobs in memory only. Our file bridge read and wrote without a lock,
 * so a tick that read the file between "added to memory" and "written" dropped the new job, and the agent was told
 * "Next fire at ..." for a job that never ran. A change now stays pending until it is on disk, and a save merges the
 * pending changes into what the file holds at that moment.
 */
export function make<T>(input: {
  key: (item: T) => string
  read: (dir?: string) => Effect.Effect<T[]>
  write: (items: T[], dir?: string) => Effect.Effect<void, Error>
  /** The file, for the lock between processes. */
  file: (dir?: string) => string
}) {
  const items = new Map<string, T>()
  const pending = new Map<string, T | undefined>()
  const lock = Semaphore.makeUnsafe(1)

  const set = (item: T) => {
    const key = input.key(item)
    items.set(key, item)
    pending.set(key, item)
  }
  const remove = (key: string) => {
    items.delete(key)
    pending.set(key, undefined)
  }
  const overlay = (stored: T[]) => {
    const out = new Map(stored.map((item) => [input.key(item), item]))
    for (const [key, item] of pending) {
      if (item === undefined) out.delete(key)
      else out.set(key, item)
    }
    return out
  }
  const replace = (next: Map<string, T>) => {
    items.clear()
    for (const [key, item] of next) items.set(key, item)
  }

  return {
    items,
    set,
    remove,
    overlay: (stored: T[]) => [...overlay(stored).values()],
    clear: () => {
      items.clear()
      pending.clear()
    },
    /** Takes the file's content; changes that are not saved yet stay. */
    sync: (dir?: string) =>
      lock.withPermits(1)(input.read(dir).pipe(Effect.map((stored) => replace(overlay(stored))))),
    /** Writes the pending changes into the file's current content. */
    persist: (dir?: string) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const saved = new Map(pending)
          const next = yield* withFileMutex(
            input.file(dir),
            Effect.gen(function* () {
              const merged = overlay(yield* input.read(dir))
              yield* input.write([...merged.values()], dir)
              return merged
            }),
          )
          for (const [key, item] of saved) if (pending.has(key) && pending.get(key) === item) pending.delete(key)
          replace(overlay([...next.values()]))
        }).pipe(Effect.uninterruptible),
      ),
  }
}

export * as SharedMap from "./shared-map"
