import * as Cause from "effect/Cause"

// DBX: a native SQLite lock error arrives wrapped (Effect SqlError, drizzle
// EffectDrizzleQueryError, or a Session error). Walk the wrappers once, in one
// place, so the log and the stored session error carry the same native cause.
export type DatabaseErrorInfo = {
  message: string
  reason: string
  code?: string
  nativeMessage: string
  operation?: string
  duration?: number
  instance: string
}

export function databaseErrorInfo(error: unknown): DatabaseErrorInfo | undefined {
  let current: any = error
  if (current?.cause && typeof current.cause === "object" && "_tag" in current.cause) {
    try {
      current = Cause.squash(current.cause as Cause.Cause<unknown>)
    } catch {}
  }
  const reason: any = current?.reason
  if (!reason) return undefined
  const tag = String(reason._tag ?? reason.constructor?.name ?? "")
  if (!tag || tag === "UnknownError") return undefined
  const native = reason.cause ?? current
  const rawCode = native?.code ?? native?.errno
  const code = rawCode === undefined ? undefined : String(rawCode)
  const operation = typeof reason.operation === "string" ? reason.operation : undefined
  return {
    message: `database busy${code ? ` (${code})` : ""}${operation ? ` during ${operation}` : ""}`,
    reason: tag,
    code,
    nativeMessage: String(native?.message ?? current?.message ?? ""),
    operation,
    duration: typeof current?.duration === "number" ? current.duration : undefined,
    instance: String(process.pid),
  }
}
