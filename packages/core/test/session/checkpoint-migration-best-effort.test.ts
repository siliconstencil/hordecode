// REV1 I4: a failed project-memory migration must never block or kill a turn.
// The turn and writer paths yield this effect; a rejected migration promise is
// a skipped migration, not a defect.

import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import {
  migrateProjectMemoryBestEffort,
  projectMemoryMigratorRef,
} from "../../src/session/checkpoint"

const withRejectingMigrator = async (body: () => Promise<void>) => {
  const previous = projectMemoryMigratorRef.current
  projectMemoryMigratorRef.current = () => Promise.reject(new Error("migration boom"))
  try {
    await body()
  } finally {
    projectMemoryMigratorRef.current = previous
  }
}

describe("migrateProjectMemoryBestEffort", () => {
  test("a rejected migration promise is skipped, not surfaced as a failure", async () => {
    await withRejectingMigrator(async () => {
      await Effect.runPromise(migrateProjectMemoryBestEffort("test-project"))
    })
  })

  test("repeated rejections stay skipped (log-once path does not rethrow)", async () => {
    await withRejectingMigrator(async () => {
      await Effect.runPromise(migrateProjectMemoryBestEffort("test-project"))
      await Effect.runPromise(migrateProjectMemoryBestEffort("test-project"))
    })
  })

  test("the migrator is still invoked for a normal key", async () => {
    const previous = projectMemoryMigratorRef.current
    const seen: string[] = []
    projectMemoryMigratorRef.current = async (key) => {
      seen.push(key)
    }
    try {
      await Effect.runPromise(migrateProjectMemoryBestEffort("normal-project"))
    } finally {
      projectMemoryMigratorRef.current = previous
    }
    expect(seen).toEqual(["normal-project"])
  })
})
