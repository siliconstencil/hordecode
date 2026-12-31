export * as DiskFull from "./disk-full"

import * as Cause from "effect/Cause"

const CODE = /^(SQLITE_FULL|ENOSPC|EDQUOT)$/
// Only the words of the database and of the file system themselves. "Failed query: ..." repeats the stored values, so a
// conversation about a full disk would be taken for one.
const TEXT = /^(?!Failed query)(?:.{0,40}database or disk is full|(?:ENOSPC|EDQUOT): )/i

/**
 * What to tell the user when a failure comes from a full disk, undefined for every other failure. The database reports
 * it below several wrappers ("Failed query: ..."), so the whole cause chain is read. Own; opencode 1.19.6 and
 * MiMo 0.1.11 show the wrapper or "Unexpected server error".
 */
export function message(error: unknown): string | undefined {
  let current = error
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth++) {
    if (Cause.isCause(current)) {
      current = Cause.squash(current)
      continue
    }
    const { message, code, cause, reason } = current as Record<"message" | "code" | "cause" | "reason", unknown>
    if ((typeof code === "string" && CODE.test(code)) || (typeof message === "string" && TEXT.test(message)))
      return "The disk is full, so Hordecode could not save its data. Free some space and try again; what was saved before is kept."
    // Effect's SqlError carries the driver's error below `reason` (core/src/database/error.ts reads locks the same way).
    current = typeof reason === "object" && reason !== null ? reason : cause
  }
  return undefined
}
