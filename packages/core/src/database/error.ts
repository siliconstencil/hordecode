import * as Cause from "effect/Cause"

// DBX: a native SQLite lock error arrives wrapped (Effect SqlError, drizzle
// EffectDrizzleQueryError, or a Session error) or raw from the legacy client.
// Walk the wrappers once, in one place, so the log and the stored session error
// carry the same native cause.
export type DatabaseErrorInfo = {
  message: string
  reason: string
  code?: string
  nativeMessage: string
  operation?: string
  duration?: number
  instance: string
}

const lockCode = (value: unknown) => {
  const code = String(value ?? "")
  return value === 5 || value === 6 || code === "SQLITE_BUSY" || code === "SQLITE_LOCKED"
}

const info = (input: {
  reason: string
  code?: unknown
  nativeMessage: string
  operation?: string
  duration?: number
}): DatabaseErrorInfo => {
  const code = input.code === undefined ? undefined : String(input.code)
  return {
    message: `database busy${code ? ` (${code})` : ""}${input.operation ? ` during ${input.operation}` : ""}`,
    reason: input.reason,
    code,
    nativeMessage: input.nativeMessage,
    operation: input.operation,
    duration: input.duration,
    instance: String(process.pid),
  }
}

export function databaseErrorInfo(error: unknown): DatabaseErrorInfo | undefined {
  let current: any = error
  if (current?.cause && typeof current.cause === "object" && "_tag" in current.cause) {
    try {
      current = Cause.squash(current.cause as Cause.Cause<unknown>)
    } catch {}
  }
  const reason: any = current?.reason
  if (!reason) {
    // DBX: the legacy client throws the bun:sqlite error directly. Classify only
    // a lock, so a constraint failure keeps its own handling.
    const code = current?.code ?? current?.errno
    if (!lockCode(code)) return undefined
    return info({
      reason: String(current?.name ?? "SQLiteError"),
      code,
      nativeMessage: String(current?.message ?? ""),
    })
  }
  const tag = String(reason._tag ?? reason.constructor?.name ?? "")
  if (!tag || tag === "UnknownError") return undefined
  const native = reason.cause ?? current
  const rawCode = native?.code ?? native?.errno
  return info({
    reason: tag,
    code: rawCode,
    nativeMessage: String(native?.message ?? current?.message ?? ""),
    operation: typeof reason.operation === "string" ? reason.operation : undefined,
    duration: typeof current?.duration === "number" ? current.duration : undefined,
  })
}
