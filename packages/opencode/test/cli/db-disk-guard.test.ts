import { describe, expect, test } from "bun:test"
import { diskGuardRefusal } from "../../src/cli/cmd/db"

const MB = 1024 * 1024

// Manual `db backup` and the pre-move backup of `db cold` wrote below db.min_free_bytes.
describe("db disk guard for manual upkeep writes", () => {
  test("refuses below the guard and names the space needed", () => {
    const text = diskGuardRefusal(100 * MB, 300 * MB)
    expect(text).toContain("100 MB free disk is below db.min_free_bytes 300 MB")
    expect(text).toContain("free 200 MB more")
  })

  test("allows at or above the guard, with the guard off, or when free disk is unknown", () => {
    expect(diskGuardRefusal(300 * MB, 300 * MB)).toBeUndefined()
    expect(diskGuardRefusal(100 * MB, 0)).toBeUndefined()
    expect(diskGuardRefusal(0, 300 * MB)).toBeUndefined()
  })
})
