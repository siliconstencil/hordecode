import { describe, expect, test } from "bun:test"
import { MessageV2 } from "../../src/session/message-v2"

function lockError() {
  const native = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY", errno: 5 })
  const reason = Object.assign(new Error("Failed to execute statement"), {
    _tag: "LockTimeoutError",
    cause: native,
    operation: "execute",
  })
  return Object.assign(new Error("Failed to execute statement"), { reason })
}

describe("DBX database error preservation", () => {
  test("a lock timeout becomes a DatabaseError with native fields", () => {
    const error = MessageV2.fromError(lockError(), { providerID: "test" as any }) as any
    expect(error.name).toBe("DatabaseError")
    expect(error.data.reason).toBe("LockTimeoutError")
    expect(error.data.code).toBe("SQLITE_BUSY")
    expect(error.data.nativeMessage).toBe("database is locked")
    expect(error.data.operation).toBe("execute")
    expect(error.data.instance).toBe(String(process.pid))
  })

  test("a raw legacy SQLite lock error becomes a DatabaseError", () => {
    const raw = Object.assign(new Error("database is locked"), {
      name: "SQLiteError",
      code: "SQLITE_BUSY",
      errno: 5,
    })
    const error = MessageV2.fromError(raw, { providerID: "test" as any }) as any
    expect(error.name).toBe("DatabaseError")
    expect(error.data.reason).toBe("SQLiteError")
    expect(error.data.code).toBe("SQLITE_BUSY")
    expect(error.data.nativeMessage).toBe("database is locked")
    expect(error.data.instance).toBe(String(process.pid))
  })
})
